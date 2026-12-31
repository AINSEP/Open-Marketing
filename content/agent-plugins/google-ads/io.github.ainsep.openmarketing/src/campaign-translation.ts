import type { NeutralCampaignLaunch, Outcome } from "@open-marketing/contracts";
import { z } from "zod";
import { array, currency, id, micros, numericId, object, parse, failure, success } from "./schema.ts";
import type { Schema } from "./schema.ts";
import { bindingSchema, planSchema } from "./schemas.ts";
import { accountConversionGoalsSchema, conversionGoalEvidence } from "./readback.ts";
import { validatePlan } from "./rules.ts";
import type { AccountBinding, SearchPlan } from "./types.ts";

/** Canonical schema-validated v2 intent; plugins depend only on contracts. */
export interface CampaignTranslationInput {
  campaign: NeutralCampaignLaunch;
  target: Pick<NeutralCampaignLaunch["targets"][number], "accountId" | "connectionId" | "nativeLeadForm" | "lifetimeBudget" | "dailyBudget" | "options">;
  resolved: unknown;
}
const postalCodeSchema = z.strictObject({
  country: z.string().max(2).regex(/^[A-Z]{2}$/), code: z.string().min(1).max(20),
  id: z.string().min(1).max(19).regex(/^[1-9][0-9]*$/),
});
type Resolved = {
  binding: AccountBinding; currencyExponent: number; creativeId: string; creativeDigest: string;
  locations: { country: string; id: string }[]; postalCodes?: z.infer<typeof postalCodeSchema>[]; cpcBidMicros: string;
  conversionGoals?: z.infer<typeof accountConversionGoalsSchema>;
  headlines: string[]; descriptions: string[]; finalUrl: string; euPoliticalAdvertising: SearchPlan["euPoliticalAdvertising"];
  additionalCreatives?: (Pick<SearchPlan, "headlines" | "descriptions"> & { creativeId: string })[];
};
const creativeCopy = { headlines: planSchema.properties!.headlines, descriptions: planSchema.properties!.descriptions };
const resolvedSchema = object({ properties: {
  binding: bindingSchema, currencyExponent: { type: "integer", minimum: 0, maximum: 3 }, creativeId: id,
  creativeDigest: { type: "string", pattern: "^[a-f0-9]{64}$", maxLength: 64 },
  locations: array({ items: object({ properties: { country: { ...currency, pattern: "^[A-Z]{2}$", maxLength: 2 }, id: numericId } }), min: 1, max: 20 }),
  postalCodes: array({ items: z.toJSONSchema(postalCodeSchema) as Schema, min: 0, max: 200 }),
  cpcBidMicros: micros, ...creativeCopy,
  conversionGoals: z.toJSONSchema(accountConversionGoalsSchema) as Schema,
  additionalCreatives: array({ items: object({ properties: { creativeId: id, ...creativeCopy } }), min: 1, max: 2 }),
  finalUrl: { type: "string", minLength: 8, maxLength: 2048, pattern: "^https://" },
  euPoliticalAdvertising: { type: "string", enum: ["CONTAINS_EU_POLITICAL_ADVERTISING", "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING"] },
}, optional: ["postalCodes", "additionalCreatives", "conversionGoals"] });

/** Translate parsed neutral intent and validated account/assets into the existing Search plan.
 * @param required - Parsed v2 intent, selected target, and server-resolved metadata (no I/O).
 * @returns A plan for createOperations' PAUSED hierarchy, or a non-retryable typed failure.
 * @example translateCampaign({ campaign: parsedLaunch, target, resolved: accountAndAssets })
 * @complexity O(g+k) time/space, g<=200 locations, k<=50 terms; no effects or activation.
 */
export function translateCampaign(required: CampaignTranslationInput): Outcome<SearchPlan> {
  const { campaign, target } = required;
  if (campaign.audience.interests) return failure({ code: "not_implemented", message: "Google Search interest targeting requires verified audience mappings" });
  if (campaign.ads.length > 3) return failure({ code: "not_implemented", message: "Google supports at most three responsive search ads" });
  if (campaign.audience.ageRange || Object.keys(target.options ?? {}).length > 0)
    return failure({ code: "not_implemented", message: "Google Search does not support custom placement, call-to-action, age range, or other target overrides" });
  const parsed = parse<Resolved>({ schema: resolvedSchema, input: required.resolved });
  if (!parsed.ok) return parsed;
  return translateBound({ campaign, target, resolved: parsed.value });
}

function translateBound({ campaign, target, resolved }: Omit<CampaignTranslationInput, "resolved"> & { resolved: Resolved }): Outcome<SearchPlan> {
  const binding = resolved.binding;
  if (binding.customerId !== target.accountId || binding.connectionId !== target.connectionId) return failure({ code: "conflict", message: "Google target differs from account binding" });
  if ((target.lifetimeBudget ?? target.dailyBudget)?.currency !== binding.currency || campaign.schedule.timezone !== binding.timezone) return failure({ code: "conflict", message: "Google currency or timezone differs from account" });
  if (resolved.creativeId !== campaign.ads[0].creativeId || resolved.creativeDigest !== campaign.creativeDigest) return failure({ code: "conflict", message: "Google creative resolution differs from intent" });
  if (campaign.objective === "traffic") return translateSearch({ campaign, target, resolved, bidding: { cpcBidMicros: resolved.cpcBidMicros } });
  const evidence = conversionGoalEvidence({ goals: resolved.conversionGoals, timezone: binding.timezone });
  if (!evidence.ok) return evidence;
  return translateSearch({ campaign, target, resolved, bidding: { objective: campaign.objective, conversionGoalDigest: evidence.value.digest } });
}

function searchBudget({ target, resolved }: { target: CampaignTranslationInput["target"]; resolved: Resolved }): Outcome<Pick<SearchPlan, "currency" | "totalAmountMicros" | "averageDailyBudgetMicros">> {
  const budget = target.lifetimeBudget ?? target.dailyBudget;
  if (!budget || (target.dailyBudget && target.lifetimeBudget)) return failure({ code: "invalid_input", message: "Give exactly one budget" });
  if (new Intl.NumberFormat("en", { style: "currency", currency: budget.currency }).resolvedOptions().maximumFractionDigits !== resolved.currencyExponent) return failure({ code: "invalid_input", message: "Google currency exponent differs from account currency units" });
  if (!Number.isSafeInteger(budget.minorUnits) || budget.minorUnits <= 0) return failure({ code: "invalid_input", message: "Google budget must be positive minor units" });
  const amount = (BigInt(budget.minorUnits) * 10n ** BigInt(6 - resolved.currencyExponent)).toString();
  return success({ value: { currency: budget.currency, ...(target.lifetimeBudget ? { totalAmountMicros: amount } : { averageDailyBudgetMicros: amount }) } });
}

/** Preserve the selected ad destination, exact-match terms, geography and units;
 * missing mappings reject the whole plan.
 * @complexity O(g+k) time/space, g<=200 locations and k<=50 terms; pure.
 */
function translateSearch(required: CampaignTranslationInput & { resolved: Resolved; bidding: Pick<SearchPlan, "objective" | "cpcBidMicros" | "conversionGoalDigest"> }): Outcome<SearchPlan> {
  const { campaign, target, resolved } = required;
  const budget = searchBudget({ target, resolved });
  if (!budget.ok) return budget;
  const geography = translateGeography({ audience: campaign.audience, resolved });
  if (!geography.ok) return geography;
  const ads = additionalAds({ campaign, resolved });
  if (!ads.ok) return ads;
  const terms = campaign.audience.searchTerms;
  if (!terms?.length) return failure({ code: "invalid_input", message: "Google Search requires explicit search terms" });
  const plan = parse<SearchPlan>({ schema: planSchema, input: {
    name: campaign.name, ...budget.value,
    ...(campaign.audience.gender && { gender: campaign.audience.gender }),
    ...required.bidding, ...(target.nativeLeadForm ? { nativeLeadForm: target.nativeLeadForm } : {}),
    startsAt: campaign.schedule.window.start, endsAt: campaign.schedule.window.end,
    ...geography.value, keywords: terms.map(text => ({ text, matchType: "EXACT" })),
    headlines: resolved.headlines, descriptions: resolved.descriptions, finalUrl: campaign.ads[0].destinationUrl, euPoliticalAdvertising: resolved.euPoliticalAdvertising,
    ...(ads.value === undefined ? {} : { additionalAds: ads.value }),
  } });
  if (!plan.ok) return plan;
  return reviewSearch({ checked: validatePlan({ plan: plan.value, binding: resolved.binding }), campaign, target });
}

function reviewSearch({ checked, campaign, target }: Pick<CampaignTranslationInput, "campaign" | "target"> & { checked: Outcome<SearchPlan> }) {
  if (!checked.ok) return checked;
  return { ...checked, review: { state: "paused", ...(target.dailyBudget && { dailyBudget: target.dailyBudget }), ...(target.lifetimeBudget && { lifetimeBudget: target.lifetimeBudget }),
    ...(campaign.audience.gender && { gender: campaign.audience.gender }), window: campaign.schedule.window,
    ...(target.nativeLeadForm && { nativeLeadForm: target.nativeLeadForm }), geography: campaign.audience.countries.join(", ") } };
}

/** Bind each later creative exactly once; URLs come only from intent. Missing/extra copies conflict.
 * @complexity O(a²) time, O(a) space, a<=2 additional ads; pure, no asset lookup I/O.
 */
function additionalAds(required: { campaign: CampaignTranslationInput["campaign"]; resolved: Resolved }): Outcome<SearchPlan["additionalAds"]> {
  const creatives = required.resolved.additionalCreatives ?? [];
  const requested = required.campaign.ads.slice(1);
  if (creatives.length !== requested.length) return failure({ code: "conflict", message: "Google creative resolution differs from intent" });
  const ads: NonNullable<SearchPlan["additionalAds"]> = [];
  for (const ad of requested) {
    const matches = creatives.filter(creative => creative.creativeId === ad.creativeId);
    if (matches.length !== 1) return failure({ code: "conflict", message: "Google creative resolution differs from intent" });
    ads.push({ headlines: matches[0].headlines, descriptions: matches[0].descriptions, finalUrl: ad.destinationUrl });
  }
  return success({ value: ads.length === 0 ? undefined : ads });
}

/** Local criteria replace country criteria; incomplete or duplicate resolution fails closed.
 * @complexity O(g) time/space, at most 200 resolved locations; pure, no lookup I/O.
 */
function translateGeography(required: { audience: CampaignTranslationInput["campaign"]["audience"]; resolved: Resolved }): Outcome<Pick<SearchPlan, "geoTargetIds" | "proximity">> {
  const { audience, resolved } = required;
  const local = audience.localTargeting;
  if (local?.kind === "radius") return success({ value: { geoTargetIds: [], proximity: {
    latitudeMicroDegrees: Math.round(local.latitude * 1e6), longitudeMicroDegrees: Math.round(local.longitude * 1e6), radiusKm: local.radiusKm,
  } } });
  const entries = local?.kind === "postal"
    ? (resolved.postalCodes ?? []).filter(entry => entry.country === audience.countries[0]).map(entry => [entry.code, entry.id] as const)
    : resolved.locations.map(entry => [entry.country, entry.id] as const);
  const requested = local?.kind === "postal" ? local.codes : audience.countries;
  const locations = new Map(entries);
  if (locations.size !== entries.length || requested.some(key => !locations.has(key))) return failure({ code: "invalid_input", message: "Google location identifiers are incomplete or duplicated" });
  return success({ value: { geoTargetIds: requested.map(key => locations.get(key)!) } });
}
