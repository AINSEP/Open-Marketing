import { createDeadlineSignal } from "@jini-ai/platform/fetch-with-timeout";
import { z } from "zod";
import type { AdCallToAction, AppError, CallContext, CallOptions, CampaignDeploymentRequired, NeutralCampaignLaunch, Outcome, PluginCapabilityDependencies } from "@open-marketing/contracts";
import { digestSchema, idSchema } from "@open-marketing/contracts";
import { readReviewedAdImage } from "./ad-image.js";
import { vendorIdSchema } from "./commands.js";
import { campaignDeploymentPlanSchema, metaCallToActions } from "./campaign-deployment.js";
import { digest, failure, parse } from "./boundary.js";
import { metaGenders, refuseLookalikes, resolveInterests } from "./audience-translation.js";
import type { TargetingSearch } from "./audience-translation.js";
import { adsGraphVersion, createConfiguredDispatch } from "./instagram-fetch.js";
import type { MetaInstagramDispatch } from "./instagram.js";
import { checkAccountStatus, checkPayment, checkInstagramLink } from "./connection-doctor.js";
import { boundContext } from "./read-capabilities.js";
import { categoryRefusal, metaSpecialCategories } from "./special-category.js";
import type { AudienceFacts, SpecialCategory } from "./special-category.js";

/** Canonical schema-validated v2 intent; plugins depend only on contracts. */
export interface CampaignTranslationInput {
  campaign: NeutralCampaignLaunch;
  target: Pick<NeutralCampaignLaunch["targets"][number], "connectionId" | "accountId" | "dailyBudget" | "lifetimeBudget" | "nativeLeadForm" | "options" | "savedAudienceExclusion">;
  resolved: unknown;
  context: CallContext;
  dependencies: PluginCapabilityDependencies;
  assets?: CampaignDeploymentRequired["assets"];
}
/** Fixed parent slots accept only earlier acknowledged IDs; these are not executable commands. */
export type MetaPausedPlan = z.infer<typeof campaignDeploymentPlanSchema>;
type ReviewedPlan = Outcome<MetaPausedPlan> & { review?: {
  state: "paused"; savedAudienceExclusion?: true; dailyBudget?: CampaignTranslationInput["target"]["dailyBudget"]; lifetimeBudget?: CampaignTranslationInput["target"]["lifetimeBudget"];
  window: MetaPausedPlan["adset"]["schedule"]; ages: { min: number; max: number }; gender?: "female" | "male"; interests?: string[]; specialCategory?: SpecialCategory; geography: string; nativeLeadForm?: CampaignTranslationInput["target"]["nativeLeadForm"];
} };
const resolvedSchema = z.strictObject({
  accountId: vendorIdSchema, currency: z.literal("USD"), currencyExponent: z.literal(2), timezone: idSchema,
  creativeId: idSchema, creativeDigest: digestSchema, vendorCreativeId: vendorIdSchema,
  ageMin: z.number().int().min(18).max(65), ageMax: z.number().int().min(18).max(65),
  specialAdCategories: z.array(z.never()).max(0),
});
const targetOptionsSchema = z.strictObject({
  pageId: z.string().optional(), instagramUserId: z.string().optional(),
  primaryText: z.string().optional(), headline: z.string().optional(),
  callToAction: z.string().optional(), pixelId: z.string().optional(),
  placements: z.never({ error: "Meta supports automatic placements only." }).optional(),
  excludedAudienceIds: z.string().regex(/^\d{1,32}(,\d{1,32}){0,9}$/, "excludedAudienceIds must be 1 to 10 Meta custom audience IDs separated by commas.").optional(),
}, { error: "Unsupported Meta campaign target option" }).optional();

/** Tells the host this translator accepts `lifetimeBudget` in place of `dailyBudget`. */
export const lifetimeBudgets = true;
export const savedAudienceExclusions = true;

/** Website traffic/leads/sales translation; supports USD fixtures or live account/Page reads.
 * @param required - Parsed v2 intent, target, account/creative metadata and call-scoped guarded dependencies.
 * @param optional - Caller cancellation for preparation reads.
 * @returns A fixed PAUSED plan or a typed validation, binding or transport failure.
 * The destination is bound into the plan; existing creatives require a scoped GET at deployment.
 * @example await translateCampaign({ campaign: parsedLaunch, target, resolved: accountAndCreative, context, dependencies })
 * @complexity ≤23 sequential GETs, ≤15 s/GET, ≤1 MiB each; postal batch ≤30 s; O(p log p) sorting, O(p) keys; one image read ≤8 MiB; no writes.
 */
export async function translateCampaign(required: CampaignTranslationInput, optional?: CallOptions): Promise<ReviewedPlan> {
  const { campaign, target } = required;
  const intent = checkIntent(required);
  if (!intent.ok) return intent;
  const { options, window: requestedWindow } = intent.value;
  const objective = await objectiveOptions(required, optional);
  if (!objective.ok) return objective;
  const metadata = await campaignMetadata(required, optional);
  if (!metadata.ok) return metadata;
  const resolved = metadata.value;
  const binding = validateResolvedBinding({ campaign, target, resolved });
  if (!binding.ok) return binding;
  const excluded = exclusions({ ids: options?.excludedAudienceIds });
  const audience = await translateAllowedAudience({ input: required, excluded }, optional);
  if (!audience.ok) return audience;
  return compilePausedPlan({ required, resolved, objective: objective.value, audience: audience.value, excluded, requestedWindow });
}

type Good<T> = Awaited<T> extends infer R ? R extends { ok: true; value: infer V } ? V : never : never;
function compilePausedPlan({ required, resolved, objective, audience, excluded, requestedWindow }: {
  required: CampaignTranslationInput; resolved: ResolvedMetadata;
  objective: Good<ReturnType<typeof objectiveOptions>>; audience: Good<ReturnType<typeof translateAudience>>;
  excluded: ReturnType<typeof exclusions>; requestedWindow: MetaPausedPlan["adset"]["schedule"];
}): ReviewedPlan {
  const { campaign, target } = required;
  const ads = campaign.ads.map((ad, index) => translatedAd({ input: required, ad, index, resolved, callToAction: objective.callToAction }));
  const adsetMarker = digest({ value: [required.context.scope, target.accountId, target.connectionId, campaign.operationId] }).slice(0, 40);
  const plan = parse({ schema: campaignDeploymentPlanSchema, input: {
    campaign: { kind: "create-campaign", name: campaign.name, objective: objective.objective, ...declaredCategory({ campaign, resolved }) },
    adset: { kind: "create-adset", name: `${campaign.name} [om:${adsetMarker}]`, campaignId: { from: "campaign" },
      targeting: { ...audience.targeting, ...reviewedAges({ campaign, resolved }), ...excluded },
      billingEvent: "IMPRESSIONS", optimizationGoal: objective.optimizationGoal, ...(objective.promotedObject ? { promotedObject: objective.promotedObject } : {}), ...(target.lifetimeBudget ? { lifetimeBudgetMinor: target.lifetimeBudget.minorUnits } : { dailyBudgetMinor: target.dailyBudget?.minorUnits }), schedule: requestedWindow },
    ...(target.savedAudienceExclusion && { savedAudienceExclusion: true }),
    ...(ads.length === 1 ? { ad: ads[0] } : { ads }), ...(target.nativeLeadForm && { nativeLeadForm: target.nativeLeadForm }),
  } });
  if (!plan.ok) return plan;
  const review = pausedReview({ adset: plan.value.adset, currency: resolved.currency, campaign, audience: audience.review, nativeLeadForm: plan.value.nativeLeadForm });
  return { ...plan, review: { ...review, ...(plan.value.savedAudienceExclusion && { savedAudienceExclusion: true }) } };
}

/** Everything that can be refused from the intent alone, before any read. */
function checkIntent(required: CampaignTranslationInput): Outcome<{ options: z.infer<typeof targetOptionsSchema>; window: MetaPausedPlan["adset"]["schedule"] }> {
  const { campaign, target } = required;
  if (unsupportedIntent(required)) return failure({ code: "not_implemented", message: "Meta requires single-link image ads without search terms" });
  const options = targetOptionsSchema.safeParse(target.options);
  if (!options.success) return failure({ code: "invalid_input", message: options.error.issues[0].message });
  const schedule = campaignDeploymentPlanSchema.shape.adset.shape.schedule.safeParse(campaign.schedule.window);
  if (!schedule.success) {
    const field = ["schedule.window", ...schedule.error.issues[0].path].join(".");
    return failure({ code: "invalid_input", message: `Meta ${field} must use whole seconds and start must precede end` });
  }
  const refused = campaign.specialCategory && categoryRefusal({ category: campaign.specialCategory, facts: audienceFacts(campaign) });
  if (refused) return failure({ code: "invalid_input", message: refused });
  return { ok: true, value: { options: options.data, window: schedule.data } };
}

/** What the approver sees: the money, dates and audience exactly as the plan will send them. */
function pausedReview({ adset, currency, campaign, audience, nativeLeadForm }: { adset: MetaPausedPlan["adset"]; currency: "USD";
  campaign: CampaignTranslationInput["campaign"]; audience: { gender?: "female" | "male"; interests?: string[] }; nativeLeadForm: MetaPausedPlan["nativeLeadForm"] }): NonNullable<ReviewedPlan["review"]> {
  const { dailyBudgetMinor, lifetimeBudgetMinor, schedule: window, targeting } = adset;
  const amount = lifetimeBudgetMinor === undefined ? { dailyBudget: { minorUnits: dailyBudgetMinor!, currency } }
    : { lifetimeBudget: { minorUnits: lifetimeBudgetMinor, currency } };
  const radius = targeting.custom_locations?.map(location => `${location.radius} km around ${location.latitude}, ${location.longitude}`).join(", ");
  const effectiveGeography = radius ?? targeting.countries?.join(", ") ?? `Postal keys ${targeting.zips!.map(zip => zip.key).join(", ")}`;
  return { state: "paused", ...amount, window, ages: { min: targeting.age_min, max: targeting.age_max }, ...audience, ...(nativeLeadForm && { nativeLeadForm }),
    ...(campaign.specialCategory && { specialCategory: campaign.specialCategory }), geography: effectiveGeography + exclusionLabel({ audiences: targeting.excluded_custom_audiences }) };
}

function audienceFacts({ audience }: CampaignTranslationInput["campaign"]): AudienceFacts {
  const { ageRange: ages, gender, interests, localTargeting, countries } = audience;
  return { ages, gender: gender !== undefined, interests: interests !== undefined, postal: localTargeting?.kind === "postal",
    radiusKm: localTargeting?.kind === "radius" ? localTargeting.radiusKm : undefined, countries };
}
/** Meta also wants the countries a declared category applies to; an undeclared campaign is unchanged. */
function declaredCategory({ campaign, resolved }: { campaign: CampaignTranslationInput["campaign"]; resolved: ResolvedMetadata }) {
  if (!campaign.specialCategory) return { specialAdCategories: resolved.specialAdCategories };
  return { specialAdCategories: [metaSpecialCategories[campaign.specialCategory]], specialAdCategoryCountry: [...campaign.audience.countries].sort() };
}
/** Housing, employment and financial ads are sent as 18-65 whatever the account default is. */
function reviewedAges({ campaign, resolved }: { campaign: CampaignTranslationInput["campaign"]; resolved: ResolvedMetadata }): { age_min: number; age_max: number } {
  const { specialCategory, audience: { ageRange } } = campaign;
  if (ageRange) return { age_min: ageRange.min, age_max: ageRange.max };
  return specialCategory && specialCategory !== "politics" ? { age_min: 18, age_max: 65 } : { age_min: resolved.ageMin, age_max: resolved.ageMax };
}
/** People in these custom audiences are not shown the ads; sorted so the readback compares exactly. */
function exclusions({ ids }: { ids?: string }): { excluded_custom_audiences?: { id: string }[] } {
  return ids === undefined ? {} : { excluded_custom_audiences: [...new Set(ids.split(","))].sort().map(id => ({ id })) };
}
/** The audience filters, refused first when the category does not allow one of the excluded audiences. */
async function translateAllowedAudience({ input, excluded }: { input: CampaignTranslationInput; excluded: ReturnType<typeof exclusions> }, optional?: CallOptions): ReturnType<typeof translateAudience> {
  const allowed = await allowedExclusions({ input, excluded }, optional);
  return allowed.ok ? translateAudience(input, optional) : allowed;
}
async function allowedExclusions({ input, excluded }: { input: CampaignTranslationInput; excluded: ReturnType<typeof exclusions> }, optional?: CallOptions): Promise<Outcome<void>> {
  const { specialCategory } = input.campaign;
  const ids = excluded.excluded_custom_audiences?.map(audience => audience.id);
  if (!ids || !specialCategory || specialCategory === "politics") return { ok: true, value: undefined };
  const session = targetingSearch(input);
  return session.ok ? refuseLookalikes({ ...session.value, audienceIds: ids }, optional) : session;
}
function exclusionLabel({ audiences }: { audiences?: readonly { id: string }[] }): string {
  return audiences === undefined ? "" : `; excluding custom audiences ${audiences.map(audience => audience.id).join(", ")}`;
}

function unsupportedIntent(required: CampaignTranslationInput): boolean {
  const { campaign } = required;
  return campaign.audience.searchTerms !== undefined || campaign.ads.length > 20 || campaign.ads.length === 0
    || (campaign.ads.length > 1 && required.resolved !== null);
}

type ResolvedMetadata = z.infer<typeof resolvedSchema> & { pageId?: string; instagramUserId?: string; imageDigests?: string[] };

function validateResolvedBinding({ campaign, target, resolved }: Pick<CampaignTranslationInput, "campaign" | "target"> & { resolved: ResolvedMetadata }): Outcome<void> {
  if (target.accountId !== resolved.accountId || (target.lifetimeBudget ?? target.dailyBudget)?.currency !== resolved.currency || campaign.schedule.timezone !== resolved.timezone) {
    return failure({ code: "conflict", message: "Meta account, currency or timezone differs" });
  }
  if (campaign.ads[0].creativeId !== resolved.creativeId || campaign.creativeDigest !== resolved.creativeDigest) {
    return failure({ code: "conflict", message: "Meta creative differs from intent" });
  }
  return { ok: true, value: undefined };
}

/** Existing-creative fixtures keep their codec; live image plans freeze each identity, digest and CTA. */
function translatedAd(required: { input: CampaignTranslationInput; ad: NeutralCampaignLaunch["ads"][number]; index: number; resolved: ResolvedMetadata; callToAction: z.infer<typeof ctaSchema> }) {
  const { campaign, target, resolved } = { ...required.input, resolved: required.resolved };
  const { ad, index } = required;
  const name = index === 0 ? campaign.name : campaign.name + " " + (index + 1);
  const base = { kind: "create-ad", name, adsetId: { from: "adset" }, destinationUrl: ad.destinationUrl };
  if (required.input.resolved !== null) return { ...base, creativeId: resolved.vendorCreativeId };
  return { ...base, assetId: ad.creativeId, digest: resolved.imageDigests?.[index], pageId: resolved.pageId,
    instagramUserId: resolved.instagramUserId, callToAction: ad.callToAction ? neutralCallToActions[ad.callToAction] : required.callToAction,
    ...adText({ ad, options: target.options, name: campaign.name }), link: ad.destinationUrl };
}
/** The ad's own neutral copy wins; older drafts fall back to target options, then the campaign name. */
function adText({ ad, options, name }: { ad: NeutralCampaignLaunch["ads"][number]; options?: Record<string, string>; name: string }) {
  const headline = ad.headline ?? options?.headline;
  return { message: ad.primaryText ?? options?.primaryText ?? name, ...(headline === undefined ? {} : { headline }),
    ...(ad.description === undefined ? {} : { description: ad.description }) };
}

type Targeting = MetaPausedPlan["adset"]["targeting"];
/** Geography plus the optional gender and interest filters, with what the reviewer must see of them. */
async function translateAudience(required: CampaignTranslationInput, optional?: CallOptions): Promise<Outcome<{
  targeting: Pick<Targeting, "countries" | "zips" | "custom_locations" | "genders" | "flexible_spec">;
  review: { gender?: "female" | "male"; interests?: string[] };
}>> {
  const geography = await translateGeography(required, optional);
  if (!geography.ok) return geography;
  const { gender, interests } = required.campaign.audience;
  const genders = gender === undefined ? {} : { genders: [metaGenders[gender]] };
  const review = gender === undefined ? {} : { gender };
  if (interests === undefined) return { ok: true, value: { targeting: { ...geography.value, ...genders }, review } };
  const session = targetingSearch(required);
  if (!session.ok) return session;
  const found = await resolveInterests({ ...session.value, names: interests }, optional);
  if (!found.ok) return found;
  return { ok: true, value: { targeting: { ...geography.value, ...genders, flexible_spec: [{ interests: found.value.map(({ id }) => ({ id })) }] },
    review: { ...review, interests: found.value.map(interest => interest.name) } } };
}

/** Bind the guarded reader to the selected scope and account before any search. */
function targetingSearch(required: CampaignTranslationInput): Outcome<TargetingSearch> {
  const configured = createConfiguredDispatch(required.dependencies);
  if (!configured.ok) return configured;
  const { configuration, dispatch } = configured.value;
  const { scope, connectionId, accountId } = configuration;
  const context = boundContext({ binding: { scope, connectionId, accountId }, call: { context: required.context,
    connection: { connectionId: required.target.connectionId, accountId: required.target.accountId } } });
  if (!context.ok) return context;
  return { ok: true, value: { dispatch, context: context.value, connectionId, accountId } };
}

/** Local criteria replace countries; postal lookup binds the selected scope/account before I/O.
 * @complexity ≤20 sequential GETs, ≤30 s, ≤1 MiB each; O(p log p) sorting, O(p) keys; inputs unchanged.
 */
async function translateGeography(required: CampaignTranslationInput, optional?: CallOptions): Promise<Outcome<
  Required<Pick<MetaPausedPlan["adset"]["targeting"], "countries">> |
  Required<Pick<MetaPausedPlan["adset"]["targeting"], "zips">> |
  Required<Pick<MetaPausedPlan["adset"]["targeting"], "custom_locations">>>> {
  const { audience } = required.campaign;
  const local = audience.localTargeting;
  if (local?.kind === "radius") {
    if (local.radiusKm < 1 || local.radiusKm > 80) return failure({ code: "invalid_input", message: "Meta radius must be 1–80 km" });
    return { ok: true, value: { custom_locations: [{ latitude: local.latitude, longitude: local.longitude, radius: local.radiusKm, distance_unit: "kilometer" }] } };
  }
  if (local?.kind !== "postal") return { ok: true, value: { countries: audience.countries } };
  if (local.codes.length > 20) return failure({ code: "invalid_input", message: "Use at most 20 postal codes, or a radius" });
  const session = targetingSearch(required);
  if (!session.ok) return session;
  const zips = await resolvePostalKeys({ ...session.value, codes: local.codes, country: audience.countries[0] }, optional);
  if (!zips.ok) return zips;
  return { ok: true, value: { zips: zips.value.sort((a, b) => a.key.localeCompare(b.key)) } };
}

const postalSearchSchema = z.object({ data: z.array(z.object({
  key: z.string().min(1).max(64), name: z.string(), type: z.string(), country_code: z.string(),
})).max(100) });

/** Resolve every code to exactly one in-country zip; partial results and descriptive fields are discarded.
 * Returns fixed invalid_input messages or the transport failure; guarded fetch owns egress audit.
 * @complexity ≤20 sequential GETs, ≤30 s, ≤1 MiB each, ≤100 rows per response; O(p) retained keys.
 */
async function resolvePostalKeys(required: { dispatch: MetaInstagramDispatch; context: CallContext; connectionId: string; accountId: string; codes: readonly string[]; country: string }, optional?: CallOptions): Promise<Outcome<NonNullable<MetaPausedPlan["adset"]["targeting"]["zips"]>>> {
  const { context, connectionId, accountId, country } = required;
  const { signal, dispose } = createDeadlineSignal({ waitMs: 30000 }, { signal: optional?.signal });
  try {
    const zips: NonNullable<MetaPausedPlan["adset"]["targeting"]["zips"]> = [];
    for (const q of required.codes) {
      const response = await required.dispatch({ context, connectionId, operationId: context.correlationId,
        effect: { operationId: context.correlationId, connectionId, accountId, effects: ["read"], argumentsDigest: digest({ value: { q, country } }), moneyExposure: null, requiredLimit: null },
        request: { method: "GET", endpoint: `https://graph.facebook.com/${adsGraphVersion}/search`,
          parameters: { type: "adgeolocation", location_types: '["zip"]', q, country_code: country, limit: "100" } }, timeoutMs: 15000,
      }, { signal });
      if (!response.ok) return response;
      const result = postalSearchSchema.safeParse(response.value);
      if (!result.success) return failure({ code: "invalid_input", message: "Invalid Meta targeting search response" });
      const matches = result.data.data.filter(row => row.type === "zip" && row.country_code === country && row.name.trim().toUpperCase() === q.toUpperCase());
      if (matches.length === 0) return failure({ code: "invalid_input", message: "Meta postal code not found" });
      if (matches.length !== 1) return failure({ code: "invalid_input", message: "Meta postal code ambiguous" });
      zips.push({ key: matches[0].key });
    }
    return { ok: true, value: zips };
  } finally { dispose(); }
}

/** One scoped reader shared by account/Page setup and objective-specific pixel ownership. */
function metadataRead(required: CampaignTranslationInput, optional?: CallOptions): Outcome<(input: { path: string; fields: string }) => Promise<Outcome<unknown>>> {
  const configured = createConfiguredDispatch(required.dependencies);
  if (!configured.ok) return configured;
  const { configuration, dispatch } = configured.value;
  const context = boundContext({ binding: { scope: configuration.scope, connectionId: configuration.connectionId, accountId: configuration.accountId }, call: { context: required.context, connection: { connectionId: required.target.connectionId, accountId: required.target.accountId } } });
  if (!context.ok) return context;
  return { ok: true, value: ({ path, fields }) => dispatch({ context: context.value, connectionId: configuration.connectionId, operationId: required.campaign.operationId,
    effect: { operationId: required.campaign.operationId, connectionId: configuration.connectionId, accountId: configuration.accountId, effects: ["read"], argumentsDigest: digest({ value: required.campaign }), moneyExposure: null, requiredLimit: null },
    request: { method: "GET", endpoint: `https://graph.facebook.com/${adsGraphVersion}/${path}`, parameters: { fields, limit: "100" } }, timeoutMs: 15000 }, optional) };
}

const objectiveSettings = {
  traffic: { objective: "OUTCOME_TRAFFIC", optimizationGoal: "LINK_CLICKS", callToAction: "LEARN_MORE" },
  leads: { objective: "OUTCOME_LEADS", optimizationGoal: "OFFSITE_CONVERSIONS", callToAction: "SIGN_UP" },
  sales: { objective: "OUTCOME_SALES", optimizationGoal: "OFFSITE_CONVERSIONS", callToAction: "SHOP_NOW" },
} as const;
type ObjectiveSettings = (typeof objectiveSettings)[keyof typeof objectiveSettings];
const ctaSchema = z.enum(metaCallToActions);
const neutralCallToActions = { learn_more: "LEARN_MORE", shop_now: "SHOP_NOW", sign_up: "SIGN_UP", contact_us: "CONTACT_US",
  book_now: "BOOK_NOW", download: "DOWNLOAD", subscribe: "SUBSCRIBE", get_quote: "GET_QUOTE" } as const satisfies Record<AdCallToAction, z.infer<typeof ctaSchema>>;
const pixelPageSchema = z.object({
  data: z.array(z.object({ id: vendorIdSchema })).max(100),
  paging: z.object({ next: z.string().min(1).max(8192).optional() }).optional(),
});
type ObjectiveOptions = { objective: MetaPausedPlan["campaign"]["objective"]; optimizationGoal: MetaPausedPlan["adset"]["optimizationGoal"]; callToAction: z.infer<typeof ctaSchema>; promotedObject?: { pixel_id: string; custom_event_type: "LEAD" | "PURCHASE" } };

/** Website leads/sales never degrade to traffic; one account-bound pixel read, no paging/retries. */
async function objectiveOptions(required: CampaignTranslationInput, optional?: CallOptions): Promise<Outcome<ObjectiveOptions>> {
  const settings = objectiveSettings[required.campaign.objective];
  const neutral = required.campaign.ads.length === 1 ? required.campaign.ads[0].callToAction : undefined;
  const cta = ctaSchema.safeParse(neutral ? neutralCallToActions[neutral] : required.target.options?.callToAction ?? settings.callToAction);
  if (!cta.success) return failure({ code: "invalid_input", message: "Choose CTA " + metaCallToActions.join(", ") });
  if (required.target.nativeLeadForm) return nativeObjective({ input: required, callToAction: cta.data });
  if (required.campaign.objective === "traffic") return { ok: true, value: { ...settings, callToAction: cta.data } };
  const pixel = vendorIdSchema.safeParse(required.target.options?.pixelId);
  if (!pixel.success) return failure({ code: "conflict", message: "Select options.pixelId for a pixel owned by this ad account" });
  const read = metadataRead(required, optional);
  if (!read.ok) return read;
  const response = await read.value({ path: `act_${required.target.accountId}/adspixels`, fields: "id" });
  if (!response.ok) return response;
  const pixels = pixelPageSchema.safeParse(response.value);
  if (!pixels.success) return failure({ code: "invalid_input", message: "Invalid Meta pixel list response" });
  return pixelOutcome({ pixels: pixels.data, pixelId: pixel.data, settings, cta: cta.data, objective: required.campaign.objective });
}

function nativeObjective({ input, callToAction }: { input: CampaignTranslationInput; callToAction: ObjectiveOptions["callToAction"] }): Outcome<ObjectiveOptions> {
  const { nativeLeadForm, options } = input.target;
  if (input.campaign.objective !== "leads" || options?.pixelId || (options?.pageId && options.pageId !== nativeLeadForm?.pageId))
    return failure({ code: "invalid_input", message: "Select one lead form page and omit the website pixel for a native form." });
  const checked = campaignDeploymentPlanSchema.shape.nativeLeadForm.safeParse(nativeLeadForm);
  if (!checked.success) return failure({ code: "invalid_input", message: "Select a valid lead form and page." });
  return { ok: true, value: { objective: "OUTCOME_LEADS", optimizationGoal: "LEAD_GENERATION", callToAction } };
}

function pixelOutcome(required: { pixels: z.infer<typeof pixelPageSchema>; pixelId: string; settings: ObjectiveSettings; cta: z.infer<typeof ctaSchema>; objective: CampaignTranslationInput["campaign"]["objective"] }): Outcome<ObjectiveOptions> {
  const { pixels, pixelId, settings, cta, objective } = required;
  if (pixels.data.some(row => row.id === pixelId)) {
    return { ok: true, value: { ...settings, callToAction: cta, promotedObject: { pixel_id: pixelId, custom_event_type: objective === "leads" ? "LEAD" : "PURCHASE" } } };
  }
  return failure({ code: "conflict", message: pixels.paging?.next
    ? "Meta returned an incomplete pixel list. Check the selected pixel in Meta Business Settings."
    : "Assign the selected pixel to this ad account in Meta Business Settings" });
}

/** Parse fixture metadata or verify the live account, Page and reviewed image before approval. */
async function campaignMetadata(required: CampaignTranslationInput, optional?: CallOptions): Promise<Outcome<ResolvedMetadata>> {
  if (required.resolved !== null) return parse({ schema: resolvedSchema, input: required.resolved });
  const read = metadataRead(required, optional);
  if (!read.ok) return read;
  const account = await read.value({ path: `act_${required.target.accountId}`, fields: "account_id,currency,timezone_name,account_status,funding_source" });
  if (!account.ok) return account;
  const status = checkAccountStatus({ input: account.value });
  if (status.status !== "pass") return failure({ code: "conflict", message: status.fix });
  const payment = checkPayment({ input: account.value });
  if (payment.status !== "pass") return failure({ code: "conflict", message: payment.fix });
  const facts = parse({ schema: z.object({ account_id: vendorIdSchema, currency: z.literal("USD"), timezone_name: idSchema }), input: account.value });
  if (!facts.ok) return failure({ code: "invalid_input", message: "Meta account must provide a valid account ID, USD currency and timezone" });
  const page = await livePage({ read: read.value, pageId: required.target.nativeLeadForm?.pageId ?? required.target.options?.pageId, instagramUserId: required.target.options?.instagramUserId });
  if (!page.ok) return page;
  const images = await reviewImages(required, optional);
  if (!images.ok) return images;
  const { creativeDigest, ads } = required.campaign;
  return { ok: true, value: { accountId: facts.value.account_id, currency: facts.value.currency, currencyExponent: 2, timezone: facts.value.timezone_name,
    creativeId: ads[0].creativeId, creativeDigest, imageDigests: images.value, vendorCreativeId: "1", ageMin: 18, ageMax: 65, specialAdCategories: [], ...page.value } };
}

/** Match the draft's ordered set digest and freeze each image's own digest for deployment. */
async function reviewImages({ campaign, assets }: Pick<CampaignTranslationInput, "campaign" | "assets">, optional?: CallOptions): Promise<Outcome<string[]>> {
  const { ads, creativeDigest } = campaign;
  const { signal, dispose } = createDeadlineSignal({ waitMs: 60000 }, { signal: optional?.signal });
  try {
    const hashes: string[] = [];
    for (const { creativeId: assetId } of ads) {
      const image = await readReviewedAdImage({ assets, assetId, digest: ads.length === 1 ? creativeDigest : undefined }, { signal });
      if (!image.ok) return imageReviewFailure({ code: image.error.code });
      hashes.push(image.value.digest);
    }
    if ((hashes.length === 1 ? hashes[0] : digest({ value: hashes })) !== creativeDigest) return failure({ code: "conflict", message: "Meta creative differs from intent" });
    return { ok: true, value: hashes };
  } finally {
    dispose();
  }
}

function imageReviewFailure({ code }: Pick<AppError, "code">): Outcome<never> {
  return failure({ code, message: code === "invalid_input"
    ? "Select or re-upload the campaign image as JPEG or PNG" : "Select or re-upload the campaign image" });
}

/** Select exactly one Page and bind its linked Instagram identity; discard raw Page metadata. */
async function livePage(required: { read: (input: { path: string; fields: string }) => Promise<Outcome<unknown>>; pageId?: string; instagramUserId?: string }): Promise<Outcome<{ pageId: string; instagramUserId: string }>> {
  const selection = z.object({ pageId: vendorIdSchema.optional(), instagramUserId: vendorIdSchema.optional() }).safeParse(required);
  if (!selection.success) return failure({ code: "invalid_input", message: "Select valid Meta Page and Instagram IDs" });
  const pageId = selection.data.pageId;
  const pages = await required.read({ path: pageId ?? "me/accounts", fields: "id,name,instagram_business_account" });
  if (!pages.ok) return failure({ code: "conflict", message: "Check access to the selected Facebook Page" });
  const pageSchema = z.object({ id: vendorIdSchema, name: z.string().max(200).optional(), instagram_business_account: z.object({ id: vendorIdSchema }).nullish() });
  const rows = parse({ schema: z.object({ data: z.array(pageSchema).max(100), paging: z.object({ next: z.string().optional() }).optional() }), input: pageId === undefined ? pages.value : { data: [pages.value] } });
  if (!rows.ok) return failure({ code: "invalid_input", message: "Meta Page response must contain valid Page IDs and Instagram links" });
  if (pageId !== undefined && rows.value.data[0].id !== pageId) return failure({ code: "conflict", message: "Meta Page ID differs from options.pageId" });
  if (rows.value.paging?.next) return failure({ code: "conflict", message: "Meta Pages truncated; select options.pageId" });
  if (rows.value.data.length !== 1) return failure({ code: "conflict", message: ("Select options.pageId from Meta Pages: " + rows.value.data.map(page => page.id).join(", ")).slice(0, 1000) });
  const selected = rows.value.data[0];
  const expectedId = selection.data.instagramUserId;
  const instagram = checkInstagramLink({ input: selected, expectedId });
  if (!instagram.instagramUserId) return failure({ code: "conflict", message: instagram.check.fix });
  return { ok: true, value: { pageId: selected.id, instagramUserId: instagram.instagramUserId } };
}
