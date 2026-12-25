import { z } from "zod";
import { digestSchema, epochSchema, idSchema, moneySchema, parseBoundary, timeWindowSchema } from "@open-marketing/contracts";
import type { Money, NeutralCampaignLaunch, Outcome, TimeWindow } from "@open-marketing/contracts";
import { vendorId } from "./commands.js";
import { failure } from "./ports.js";
import { boundInput } from "./transport.js";

const name = z.string().min(1).max(255);
const gender = z.enum(["female", "male"]);
const age = z.string().regex(/^(?:1[89]|[2-5]\d|6[0-5])$/);
const interestName = z.string().trim().min(1).max(80);
const ageRange = z.strictObject({ min: z.int().positive(), max: z.int().positive() }).refine(range => range.min <= range.max);
const targetingSpec = z.strictObject({
  LOCATION: z.array(z.string().regex(/^[A-Z]{2}$/)).min(1).max(20).refine(values => new Set(values).size === values.length),
  MINIMUM_AGE: age.optional(), MAXIMUM_AGE: age.optional(), GENDER: z.tuple([gender]).optional(),
  INTEREST: z.array(vendorId).min(1).max(10).refine(ids => new Set(ids).size === ids.length).optional(),
}).refine(spec => pairedAges({ min: spec.MINIMUM_AGE, max: spec.MAXIMUM_AGE }));
const destination = z.url({ protocol: /^https?$/ }).max(2048);
const micros = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const countries = targetingSpec.shape.LOCATION;

// The API represents both inclusive age limits as strings. Compare the years numerically.
function pairedAges({ min, max }: { min?: string; max?: string }) {
  if (min === undefined) return max === undefined;
  return max !== undefined && Number(min) <= Number(max);
}

function oneBudget({ daily, lifetime }: { daily?: unknown; lifetime?: unknown }) {
  return (daily === undefined) !== (lifetime === undefined);
}
/** Complete frozen traffic plan; literal flags exclude activation, automatic targeting and Performance+.
 * Parent slots are the only fields replaced at dispatch. @example campaignDeploymentPlanSchema.safeParse(plan)
 */
export const campaignDeploymentPlanSchema = z.strictObject({
  accountId: vendorId, currency: z.string().regex(/^[A-Z]{3}$/), timezone: idSchema,
  campaign: z.strictObject({ name, status: z.literal("PAUSED"), objective_type: z.literal("CONSIDERATION"), daily_spend_cap: micros.optional(), lifetime_spend_cap: micros.optional(),
    start_time: epochSchema, end_time: epochSchema, is_campaign_budget_optimization: z.literal(true), is_flexible_daily_budgets: z.literal(false), is_automated_campaign: z.literal(false), is_performance_plus: z.literal(false) })
    .refine(value => oneBudget({ daily: value.daily_spend_cap, lifetime: value.lifetime_spend_cap }), "Give exactly one campaign spend cap"),
  adGroup: z.strictObject({ name, status: z.literal("PAUSED"), campaign_id: z.strictObject({ from: z.literal("campaign") }),
    billable_event: z.literal("CLICKTHROUGH"), bid_strategy_type: z.literal("MAX_BID"), bid_in_micro_currency: micros,
    auto_targeting_enabled: z.literal(false), is_creative_optimization: z.literal(false), targeting_spec: targetingSpec }),
  ad: z.strictObject({ name, status: z.literal("PAUSED"), ad_group_id: z.strictObject({ from: z.literal("adGroup") }), creative_type: z.literal("REGULAR"), pin_id: vendorId }),
}).refine(value => value.campaign.start_time < value.campaign.end_time);
/** One campaign, one manual-CPC country-targeted group, one existing-Pin ad. */
export type PinterestPausedPlan = z.infer<typeof campaignDeploymentPlanSchema>;
const audienceSchema = z.strictObject({ countries, searchTerms: z.array(idSchema).max(100).optional(),
  ageRange: ageRange.optional(), gender: gender.optional(), interests: z.array(interestName).min(1).max(10).optional() });
const campaignSchema = z.strictObject({
  name, objective: idSchema, schedule: z.strictObject({ window: timeWindowSchema, timezone: idSchema }),
  audience: audienceSchema, creativeIds: z.array(idSchema).min(1).max(20), creativeDigest: digestSchema,
  destinationUrl: destination.optional(),
});
const targetSchema = z.strictObject({ accountId: vendorId, dailyBudget: moneySchema.optional(), lifetimeBudget: moneySchema.optional() })
  .refine(value => oneBudget({ daily: value.dailyBudget, lifetime: value.lifetimeBudget }), "Give exactly one budget");
const inputSchema = z.strictObject({ campaign: campaignSchema, target: targetSchema, resolved: z.unknown() });

/** Legacy callers supply a resolved Pin; current launches also bind the requested destination. */
export type CampaignTranslationInput = z.input<typeof inputSchema>;
type NeutralInput = {
  campaign: NeutralCampaignLaunch;
  target: Pick<NeutralCampaignLaunch["targets"][number], "accountId" | "dailyBudget" | "lifetimeBudget" | "options">;
  resolved: unknown;
};
type ResolvedInput = z.infer<typeof inputSchema>;
const resolvedSchema = z.strictObject({ accountId: vendorId, currency: z.string().regex(/^[A-Z]{3}$/), currencyExponent: z.number().int().min(0).max(3),
  timezone: idSchema, creativeId: idSchema, creativeDigest: digestSchema, pinId: vendorId, unitCost: moneySchema, destinationUrl: destination.optional(),
  interests: z.array(z.strictObject({ name: interestName, id: vendorId })).max(10).optional() });
type Resolved = z.infer<typeof resolvedSchema>;
type Review = { state: "paused"; window: TimeWindow; geography: string; dailyBudget?: Money; lifetimeBudget?: Money;
  ages?: z.infer<typeof ageRange>; gender?: z.infer<typeof gender>; interests?: string[] };
type Translation = Outcome<PinterestPausedPlan> & { review?: Review };

// The host uses this declaration before passing a total budget to a translator.
export const lifetimeBudgets = true;

/** Pure translation; unsupported/unverified evidence returns a typed denial before any I/O.
 * @param required - Neutral traffic intent, selected budget, account/creative binding and manual bid.
 * @returns Exact PAUSED plan or invalid_input/conflict/not_implemented; never rounds money/time.
 * @example translateCampaign({ campaign: parsedLaunch, target, resolved: accountAndPin })
 * @complexity O(c) time/space, c<=20 countries; JSON boundary <=64KiB.
 */
export function translateCampaign(required: CampaignTranslationInput | NeutralInput): Translation {
  const { campaign, target, resolved } = required;
  if ("ads" in campaign) {
    const projected = projectNeutral({ campaign, target, resolved });
    return projected.ok ? preparePlan({ input: projected.value, review: true }) : projected;
  }
  return preparePlan({ input: required, review: false });
}

/** The existing Pin supplies the final destination and copy; unsupported overrides must not disappear. */
function projectNeutral({ campaign, target, resolved }: NeutralInput): Outcome<CampaignTranslationInput> {
  const [ad] = campaign.ads;
  if (campaign.ads.length !== 1 || !ad || campaign.specialCategory || campaign.audience.localTargeting || Object.keys(target.options ?? {}).length)
    return failure({ code: "not_implemented", message: "Use one existing creative and country targeting without destination overrides or special categories." });
  const { creativeId, destinationUrl, ...copy } = ad;
  if (Object.values(copy).some(value => value !== undefined))
    return failure({ code: "not_implemented", message: "The existing creative supplies the ad copy." });
  const { name, objective, schedule, audience, creativeDigest } = campaign;
  const { accountId, dailyBudget, lifetimeBudget } = target;
  return { ok: true, value: { campaign: { name, objective, schedule, audience, creativeIds: [creativeId], creativeDigest, destinationUrl },
    target: { accountId, dailyBudget, lifetimeBudget }, resolved } };
}

function preparePlan({ input, review }: { input: unknown; review: boolean }): Translation {
  const bounded = boundInput({ input });
  if (!bounded.ok) return bounded;
  const parsed = parseBoundary({ schema: inputSchema, input: bounded.value });
  if (!parsed.ok) return parsed;
  const { campaign, target } = parsed.value;
  if (campaign.objective !== "traffic" || campaign.creativeIds.length !== 1 || campaign.audience.searchTerms !== undefined)
    return failure({ code: "not_implemented" });
  const metadata = resolvedSchema.safeParse(parsed.value.resolved);
  if (!metadata.success) return failure({ code: "not_implemented", message: "Scoped account and creative metadata are required." });
  return boundPlan({ campaign, target, resolved: metadata.data, review });
}

function boundPlan(required: Pick<ResolvedInput, "campaign" | "target"> & { resolved: Resolved; review: boolean }): Translation {
  const { campaign, target, resolved } = required;
  const budget = target.lifetimeBudget ?? target.dailyBudget;
  if (!budget) return failure({ code: "invalid_input" });
  if (!bindingMatches({ campaign, accountId: target.accountId, budget, resolved })) return failure({ code: "conflict" });
  const targeting = translateTargeting({ audience: campaign.audience, resolved });
  if (!targeting.ok) return targeting;
  const plan = pausedPlan({ campaign, budget, lifetime: target.lifetimeBudget !== undefined, resolved, targeting: targeting.value });
  if (!plan.ok || !required.review) return plan;
  return { ...plan, review: planReview({ campaign, target }) };
}

/** Binding decisions only; account, currency, timezone, creative and bid must be consistent. O(1). */
function bindingMatches({ campaign, accountId, budget, resolved }: { campaign: ResolvedInput["campaign"]; accountId: string; budget: Money; resolved: Resolved }): boolean {
  return accountId === resolved.accountId && budget.currency === resolved.currency && resolved.unitCost.currency === resolved.currency
    && campaign.schedule.timezone === resolved.timezone && campaign.creativeIds[0] === resolved.creativeId && campaign.creativeDigest === resolved.creativeDigest
    && (campaign.destinationUrl === undefined || campaign.destinationUrl === resolved.destinationUrl);
}

function translateTargeting({ audience, resolved }: { audience: ResolvedInput["campaign"]["audience"]; resolved: Resolved }): Outcome<z.infer<typeof targetingSpec>> {
  const { ageRange: ages, gender, interests } = audience;
  if (ages && (ages.min < 18 || ages.max > 65)) return failure({ code: "not_implemented", message: "Use an exact age range between 18 and 65." });
  const ids = resolveInterests({ interests, resolved: resolved.interests });
  if (!ids.ok) return ids;
  return parseBoundary({ schema: targetingSpec, input: { LOCATION: audience.countries,
    ...(ages && { MINIMUM_AGE: String(ages.min), MAXIMUM_AGE: String(ages.max) }),
    ...(gender && { GENDER: [gender] }), ...(ids.value && { INTEREST: ids.value }),
  } });
}

function resolveInterests({ interests, resolved = [] }: { interests?: string[]; resolved?: NonNullable<Resolved["interests"]> }): Outcome<string[] | undefined> {
  if (!interests) return { ok: true, value: undefined };
  const byName = new Map(resolved.map(entry => [entry.name.toLowerCase(), entry.id]));
  const ids = interests.map(interest => byName.get(interest.toLowerCase()));
  if (byName.size !== resolved.length || ids.some(id => id === undefined) || new Set(ids).size !== interests.length)
    return failure({ code: "not_implemented", message: "Each interest needs a distinct, verified platform interest ID." });
  return { ok: true, value: ids as string[] };
}

function planReview({ campaign, target }: Pick<ResolvedInput, "campaign" | "target">): Review {
  const { countries, ageRange: ages, gender, interests } = campaign.audience;
  return { state: "paused", window: campaign.schedule.window, geography: countries.join(", "),
    ...(target.dailyBudget && { dailyBudget: target.dailyBudget }), ...(target.lifetimeBudget && { lifetimeBudget: target.lifetimeBudget }),
    ...(ages && { ages }), ...(gender && { gender }), ...(interests && { interests }),
  };
}

/** Integer money conversion rejects overflow; timestamps must already be exact Unix seconds. O(c). */
function pausedPlan(required: { campaign: ResolvedInput["campaign"]; budget: Money; lifetime: boolean; resolved: Resolved; targeting: z.infer<typeof targetingSpec> }): Outcome<PinterestPausedPlan> {
  const { campaign, budget, lifetime, resolved, targeting } = required;
  const times = campaign.schedule.window;
  if (times.start % 1000 !== 0 || times.end % 1000 !== 0) return failure({ code: "not_implemented" });
  if (new Intl.NumberFormat("en", { style: "currency", currency: resolved.currency }).resolvedOptions().maximumFractionDigits !== resolved.currencyExponent) return failure({ code: "not_implemented" });
  const multiplier = 10n ** BigInt(6 - resolved.currencyExponent);
  const budgetMicros = Number(BigInt(budget.minorUnits) * multiplier);
  const spendCap = lifetime ? { lifetime_spend_cap: budgetMicros } : { daily_spend_cap: budgetMicros };
  const bid = Number(BigInt(resolved.unitCost.minorUnits) * multiplier);
  return parseBoundary({ schema: campaignDeploymentPlanSchema, input: {
    accountId: resolved.accountId, currency: resolved.currency, timezone: resolved.timezone,
    campaign: { name: campaign.name, status: "PAUSED", objective_type: "CONSIDERATION", ...spendCap, start_time: times.start / 1000, end_time: times.end / 1000,
      is_campaign_budget_optimization: true, is_flexible_daily_budgets: false, is_automated_campaign: false, is_performance_plus: false },
    adGroup: { name: campaign.name, status: "PAUSED", campaign_id: { from: "campaign" }, billable_event: "CLICKTHROUGH", bid_strategy_type: "MAX_BID", bid_in_micro_currency: bid,
      auto_targeting_enabled: false, is_creative_optimization: false, targeting_spec: targeting },
    ad: { name: campaign.name, status: "PAUSED", ad_group_id: { from: "adGroup" }, creative_type: "REGULAR", pin_id: resolved.pinId },
  } });
}
