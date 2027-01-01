import { humanizeSkillCategory, useI18n } from '@jini-ai/ui';
import { approvalTranslator, useApprovalText } from './approval-text.js';
import { z } from "zod";
import { campaignActivationInputSchema, campaignActivationName, campaignActivationReviewSchema, campaignValidationEvidenceSchema, confirmationCardSchema, moneySchema, neutralCampaignLaunchSchema, parseBoundary } from "@open-marketing/contracts";
import type { ApprovalResponse, ConfirmationCard, Outcome } from "@open-marketing/contracts";
import { isSafeUiValue } from "../../../shared/api/index.js";
import { formatDateTime } from '../../../shared/ui/format-date.js';

function denied<T>({ code = "forbidden" }: { code?: "forbidden" | "expired" } = {}): Outcome<T> { return { ok: false, error: { code, message: "Card is unavailable, expired, or does not permit this choice", retryable: false } }; }
/** Reject unsafe display data intact. Client checks add friction and never grant authority. */
export function readApprovalCard(required: { input: unknown }): Outcome<ConfirmationCard> {
  if (!isSafeUiValue({ value: required.input, maxCharacters: 131072 })) return denied();
  const parsed = parseBoundary({ schema: confirmationCardSchema, input: required.input });
  if (!parsed.ok) return parsed;
  const card = parsed.value;
  if (["spend", "destructive"].includes(card.classification) && card.allowedChoices.some(choice => isBroadChoice({ choice }))) return denied();
  return parsed;
}
function isBroadChoice(required: { choice: string }): boolean { return required.choice === "always_allow" || required.choice === "allow_chat"; }
/** Echo the immutable identifiers/digest and only a server-offered choice; never reconstruct arguments.
 * @example prepareApproval({ card, choice: "allow", now })
 * @complexity O(card bytes), bounded to 131072 characters including the card envelope.
 */
export function prepareApproval(required: { card: unknown; choice: ApprovalResponse["choice"]; now: number }): Outcome<ApprovalResponse> {
  const parsed = readApprovalCard({ input: required.card });
  if (!parsed.ok) return parsed;
  const card = parsed.value;
  if (card.decision || !card.allowedChoices.includes(required.choice)) return denied();
  if (required.now >= card.expiresAt) return denied({ code: "expired" });
  return { ok: true, value: { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: required.choice } };
}

const groupedLaunchSchema = z.object({ tool: z.literal('om_campaign_deploy_paused'),
  campaign: neutralCampaignLaunchSchema,
  review: z.string().max(4096).optional(),
  calls: z.array(z.unknown()).min(1).max(4).optional(), validation: z.array(campaignValidationEvidenceSchema).max(4).default([]),
  destinationReviews: z.array(z.object({ state: z.enum(['paused', 'draft']), dailyBudget: moneySchema.optional(), lifetimeBudget: moneySchema.optional(),
    ages: z.object({ min: z.int().positive(), max: z.int().positive() }).refine(ages => ages.min <= ages.max).optional(),
    gender: z.enum(['female', 'male']).optional(), interests: z.array(z.string().min(1).max(200)).min(1).max(10).optional(),
    specialCategory: z.enum(['housing', 'employment', 'financial_services', 'politics']).optional(),
    geography: z.string().min(1).max(1400) }).nullable()).max(4).default([]) });
export interface LaunchDestinationSummary { readonly key: string; readonly vendor: string; readonly account: string; readonly connection: string; readonly budgetText: string; readonly state: string; readonly ages?: string; readonly gender?: string; readonly interests?: string; readonly specialCategory?: string; readonly geography?: string; readonly savedAudienceExclusion?: string; readonly nativeLeadForm?: string; readonly formPage?: string; readonly validation?: string }

function scheduleDates({ window, timezone, locale }: { window: { start: number; end: number }; timezone: string; locale: string }) {
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: timezone });
  return date.format(window.start) + ' → ' + date.format(window.end) + ' · ' + timezone;
}

const specialCategoryText = { housing: 'Special ad category: housing', employment: 'Special ad category: jobs',
  financial_services: 'Special ad category: financial products and services', politics: 'Special ad category: elections and social issues' } as const;

function requestedGeography({ countries, localTargeting }: z.infer<typeof neutralCampaignLaunchSchema>['audience']) {
  if (!localTargeting) return countries.join(', ');
  if (localTargeting.kind === 'postal') return countries.join(', ') + ' · ' + localTargeting.codes.join(', ');
  const { latitude, longitude, radiusKm } = localTargeting;
  return countries.join(', ') + ' · ' + latitude + ', ' + longitude + ' · ' + radiusKm + ' km';
}

function audienceLabels({ review, t }: { review: { gender?: 'female' | 'male'; interests?: string[]; specialCategory?: keyof typeof specialCategoryText } | null | undefined; t: ReturnType<typeof useApprovalText> }) {
  return {
    specialCategory: review?.specialCategory ? t(specialCategoryText[review.specialCategory]) : undefined,
    gender: review?.gender ? t(review.gender === 'female' ? 'Women only' : 'Men only') : undefined,
    interests: review?.interests ? t('Interests: {interests}', { interests: review.interests.join(', ') }) : undefined,
  };
}

/** A lifetime budget is one total, so it is never shown with a per-day figure. */
function budgetLabel({ review, target, locale, t }: { review: { dailyBudget?: Amount; lifetimeBudget?: Amount } | null | undefined;
  target: { dailyBudget?: Amount; lifetimeBudget?: Amount; expectedExposure: Amount }; locale: string; t: ReturnType<typeof useApprovalText> }) {
  const lifetime = review?.lifetimeBudget ?? target.lifetimeBudget;
  if (lifetime) return t('Lifetime budget: {budget} (total for the whole flight)', { budget: summaryMoney({ money: lifetime, locale, t }) });
  return t('Daily budget: {budget} · Nominal flight estimate: {exposure}', {
    budget: summaryMoney({ money: (review?.dailyBudget ?? target.dailyBudget)!, locale, t }),
    exposure: summaryMoney({ money: target.expectedExposure, locale, t }),
  });
}
type Amount = { currency: string; minorUnits: number };

function expiryDate({ epoch, locale }: { epoch: number; locale: string }) {
  if (epoch > 8640000000000000) return String(epoch);
  return formatDateTime({ value: epoch, locale });
}

function exclusionLabel({ selection, t }: { selection: z.infer<typeof neutralCampaignLaunchSchema>['targets'][number]['savedAudienceExclusion']; t: ReturnType<typeof useApprovalText> }) {
  return selection && t('Exclude {audience} · Send consented contacts to a separate audience', { audience: selection.name });
}

/** Display an optional grouped summary without replacing or altering the complete frozen arguments.
 * Invalid/oversized/secret-bearing cards yield no summary and remain subject to readApprovalCard.
 * @example useLaunchSummary({ card });
 * @complexity O(b) validation (b <=128 KiB); at most four destinations, no I/O.
 */
export function useLaunchSummary(required: { card: unknown; compact?: boolean }) {
  const { locale } = useI18n();
  const t = useApprovalText();
  const card = readApprovalCard({ input: required.card });
  if (!card.ok) return null;
  const parsed = groupedLaunchSchema.safeParse(card.value.arguments);
  if (!parsed.success) return null;
  const { campaign, calls, validation, destinationReviews } = parsed.data;
  const numbers = new Intl.NumberFormat(locale);
  return { name: campaign.name, notice: parsed.data.review, objective: t(campaign.objective), creativeCount: numbers.format(campaign.ads.length),
    schedule: scheduleDates({ ...campaign.schedule, locale }),
    callCount: numbers.format(calls?.length ?? campaign.targets.length), expires: expiryDate({ epoch: card.value.expiresAt, locale }),
    destinations: campaign.targets.map((target, index) => {
      const review = destinationReviews[index];
      // The first owner card has the frozen intent. Platform preparation follows approval.
      const audience = review ?? { ...campaign.audience, ages: campaign.audience.ageRange, specialCategory: campaign.specialCategory };
      return { key: String(index), vendor: humanizeSkillCategory(target.pluginId), account: t('Account {account}', { account: target.accountId }),
        connection: humanizeSkillCategory(target.connectionId),
        budgetText: budgetLabel({ review, target, locale, t }),
        state: destinationState({ state: review?.state, t }),
        ages: audience.ages ? t('Ages {ages}', { ages: numbers.format(audience.ages.min) + '–' + numbers.format(audience.ages.max) }) : undefined,
        ...audienceLabels({ review: audience, t }),
        geography: t('Geography: {geography}', { geography: review?.geography ?? requestedGeography(campaign.audience) }),
        savedAudienceExclusion: exclusionLabel({ selection: target.savedAudienceExclusion, t }),
        nativeLeadForm: target.nativeLeadForm && t('Lead form: {form} ({id})', { form: target.nativeLeadForm.formName, id: target.nativeLeadForm.formId }),
        formPage: target.nativeLeadForm && t('Form page ID: {id}', { id: target.nativeLeadForm.pageId }),
        validation: validationLabel({ evidence: validation[index], compact: required.compact, t }) };
    }),
  };
}

function destinationState({ state, t }: { state?: 'draft' | 'paused'; t: ReturnType<typeof useApprovalText> }) {
  return t(state === 'draft' ? 'Draft · non-serving' : state === 'paused' ? 'Paused · non-serving' : 'Paused or draft · non-serving');
}

function validationLabel({ evidence, compact, t }: { evidence: z.infer<typeof campaignValidationEvidenceSchema> | undefined; compact?: boolean; t: ReturnType<typeof useApprovalText> }) {
  if (evidence?.status !== 'validated') return t('Not checked by the ad platform');
  return compact ? undefined : t('Checked by the ad platform');
}
/** Currency units are formatted independently; never combine destinations or imply a spending cap. */
export function summaryMoney(required: { money: { currency: string; minorUnits: number }; locale?: string; t?: ReturnType<typeof useApprovalText> }): string {
  try {
    const format = new Intl.NumberFormat(required.locale === 'en' ? 'en-US' : required.locale ?? 'en-US', { style: 'currency', currency: required.money.currency });
    return format.format(required.money.minorUnits / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2));
  } catch { /* Unsupported currencies still need the original amount and currency displayed. */ const args = { amount: new Intl.NumberFormat(required.locale ?? 'en-US').format(required.money.minorUnits), currency: required.money.currency };
    const t = required.t ?? approvalTranslator({ locale: required.locale });
    return t('{amount} minor units {currency}', args); }
}

/** Project activation facts into the existing approval card without editing its exact arguments. */
export function useActivationSummary({ card }: { card: unknown }) {
  const { locale } = useI18n();
  const t = useApprovalText();
  const checked = readApprovalCard({ input: card });
  if (!checked.ok) return null;
  const parsed = z.strictObject({ tool: z.literal(campaignActivationName), input: campaignActivationInputSchema,
    activation: campaignActivationReviewSchema }).safeParse(checked.value.arguments);
  if (!parsed.success) return null;
  const { activation, input } = parsed.data;
  const { accountLimit, coverage } = activation;
  const money = (amount: typeof activation.dailyCeiling) => summaryMoney({ money: amount, locale, t });
  const provider = humanizeSkillCategory(activation.pluginId);
  return { name: activation.name, destination: t('Campaign {campaign} · Deployment {deployment} · Account {account}', {
    campaign: input.campaignId, deployment: input.deploymentOperationId, account: provider + ' ' + activation.connectionId + ' / ' + activation.accountId,
  }), schedule: scheduleDates({ window: coverage, timezone: activation.timezone, locale }),
    expires: expiryDate({ epoch: checked.value.expiresAt, locale }),
    budget: t(activation.budgetKind === 'lifetime' ? 'Lifetime budget: {budget} (total for the whole flight)' : 'Configured daily budget: {budget}', { budget: money(activation.configuredBudget) })
      + (input.budgetIncrease ? ' → ' + money(input.budgetIncrease.dailyBudget) : ''),
    spendCap: input.budgetIncrease && money(input.budgetIncrease.spendCap),
    ceilings: t('Maximum billed per day: {daily} · Maximum billed for flight: {flight}', { daily: money(activation.dailyCeiling), flight: money(activation.flightCeiling) }) + ' (' + activation.flightCeiling.currency + ')',
    account: t('Resettable account cap: {cap} · Current room: {room}', { cap: money(accountLimit.cap), room: money(accountLimit.room) }),
    workspace: activation.workspaceDailyCap && activation.workspaceDailyRoom
      ? t('Workspace daily cap: {cap} · Room today: {room}', { cap: money(activation.workspaceDailyCap), room: money(activation.workspaceDailyRoom) })
      : t('No workspace daily cap set'),
    entities: input.budgetIncrease ? [] : activation.entities.map(entity => ({ id: entity.entityId, text: entity.kind + ' ' + entity.entityId + ' · PAUSED → ACTIVE' })),
  };
}
