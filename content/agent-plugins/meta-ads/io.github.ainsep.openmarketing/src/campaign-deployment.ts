import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import { callContextSchema, pluginConfigurationSchema, idSchema, digestSchema, nativeLeadFormSchema, campaignValidateInputSchema } from "@open-marketing/contracts";
import type { AppError, CallContext, CampaignDeploymentRequired, CampaignDeploymentReceipt, CampaignValidateOutput, CallOptions, Outcome, PluginCapability, PluginCapabilityDependencies, ServiceContext } from "@open-marketing/contracts";
import { budgetFields, commandSchema, vendorIdSchema } from "./commands.js";
import { boundedJson, digest, failure, parse } from "./boundary.js";
import type { MetaInstagramDispatch } from "./instagram.js";
import { paymentFix, appLiveFix } from "./connection-doctor.js";
import { populateSavedExclusion } from "./campaign-exclusion.js";
import { uploadAdImage } from "./ad-image.js";
import { adsGraphVersion, createConfiguredDispatch } from "./instagram-fetch.js";
import { isPolitical, metaSpecialCategories, specialPlanAllowed } from "./special-category.js";

const targetingSchema = z.strictObject({
  countries: commandSchema.options[1].shape.targeting.shape.countries.optional(),
  zips: z.array(z.strictObject({ key: z.string().min(1).max(64) })).min(1).max(200).optional(),
  custom_locations: z.array(z.strictObject({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180),
    radius: z.number().min(1).max(80), distance_unit: z.literal("kilometer") })).length(1).optional(),
  excluded_custom_audiences: z.array(z.strictObject({ id: vendorIdSchema })).min(1).max(10).optional(),
  genders: z.array(z.union([z.literal(1), z.literal(2)])).length(1).optional(),
  flexible_spec: z.array(z.strictObject({ interests: z.array(z.strictObject({ id: vendorIdSchema })).min(1).max(10) })).length(1).optional(),
  age_min: commandSchema.options[1].shape.targeting.shape.age_min,
  age_max: commandSchema.options[1].shape.targeting.shape.age_max,
}).refine(value => [value.countries, value.zips, value.custom_locations].filter(item => item !== undefined).length === 1,
  { params: { requiredFields: ["countries", "zips", "custom_locations"] } })
  .refine(value => value.age_min <= value.age_max, { path: ["age_max"] })
  .describe("Include exactly one of countries, zips, or custom_locations. Give age_min and age_max in order.");

/** Closed traffic, lead and sales plan with one geography and an explicit destination.
 * Parent slots cannot name arbitrary substitution paths; parsing enforces geography exclusivity.
 */
const existingAdSchema = commandSchema.options[2].extend({ adsetId: z.strictObject({ from: z.literal("adset") }), destinationUrl: z.url({ protocol: /^https?$/ }).max(2048) });
/** Meta button types this plugin builds; core sends neutral values mapped in campaign-translation. */
export const metaCallToActions = ["LEARN_MORE", "SIGN_UP", "SHOP_NOW", "CONTACT_US", "BOOK_NOW", "DOWNLOAD", "SUBSCRIBE", "GET_QUOTE"] as const;
const imageAdSchema = existingAdSchema.omit({ creativeId: true }).extend({ assetId: idSchema, digest: digestSchema, pageId: vendorIdSchema, instagramUserId: vendorIdSchema, callToAction: z.enum(metaCallToActions), message: z.string().min(1).max(5000), headline: z.string().min(1).max(255).optional(), description: z.string().min(1).max(255).optional(), link: z.url({ protocol: /^https?$/ }).max(2048) });
const adSchema = z.union([existingAdSchema, imageAdSchema.refine(value => value.link === value.destinationUrl)]);
const nativeFormBinding = nativeLeadFormSchema.extend({ formId: vendorIdSchema, pageId: vendorIdSchema });
export const campaignDeploymentPlanSchema = z.strictObject({
  campaign: commandSchema.options[0].extend({ objective: z.enum(["OUTCOME_TRAFFIC", "OUTCOME_LEADS", "OUTCOME_SALES"]), specialAdCategories: z.array(z.enum(Object.values(metaSpecialCategories))).max(1).describe("Required. Use [] for no special category; otherwise use one listed category and give specialAdCategoryCountry.") }),
  adset: commandSchema.options[1].extend({ campaignId: z.strictObject({ from: z.literal("campaign") }), targeting: targetingSchema, schedule: commandSchema.options[1].shape.schedule.unwrap(), optimizationGoal: z.enum(["LINK_CLICKS", "OFFSITE_CONVERSIONS", "LEAD_GENERATION"]), promotedObject: z.strictObject({ pixel_id: vendorIdSchema, custom_event_type: z.enum(["LEAD", "PURCHASE"]) }).optional() })
    .describe("Give exactly one of dailyBudgetMinor or lifetimeBudgetMinor."),
  nativeLeadForm: nativeFormBinding.optional(),
  savedAudienceExclusion: z.literal(true).optional().describe("A reviewed workspace audience is supplied by the launch flow."),
  ad: adSchema.optional(),
  ads: z.array(adSchema).min(1).max(20).optional(),
}).refine(value => !value.savedAudienceExclusion || (value.adset.targeting.excluded_custom_audiences?.length ?? 0) < 10,
  { path: ["adset", "targeting", "excluded_custom_audiences"], message: "Leave one of the ten exclusion slots for the saved audience" })
  .refine(value => {
  if (Boolean(value.ad) === Boolean(value.ads)) return false;
  if (value.nativeLeadForm) return nativePlanAllowed(value);
  if (value.campaign.objective === "OUTCOME_TRAFFIC") return value.adset.optimizationGoal === "LINK_CLICKS" && value.adset.promotedObject === undefined;
  const event = value.campaign.objective === "OUTCOME_LEADS" ? "LEAD" : "PURCHASE";
  return value.adset.optimizationGoal === "OFFSITE_CONVERSIONS" && value.adset.promotedObject?.custom_event_type === event;
}).refine(value => (value.adset.dailyBudgetMinor === undefined) !== (value.adset.lifetimeBudgetMinor === undefined),
  { path: ["adset"], message: "Give exactly one ad set budget", params: { requiredFields: ["dailyBudgetMinor", "lifetimeBudgetMinor"] } })
  .refine(specialPlanAllowed, "A special ad category needs its countries and the targeting Meta allows for it");
/** A native form is the sole conversion destination and all new creatives must use its page. */
function nativePlanAllowed({ campaign, adset, nativeLeadForm, ad, ads }: {
  campaign: { objective: string }; adset: { optimizationGoal: string; promotedObject?: unknown };
  nativeLeadForm?: { pageId: string }; ad?: z.infer<typeof adSchema>; ads?: z.infer<typeof adSchema>[];
}) {
  if (campaign.objective !== "OUTCOME_LEADS" || adset.optimizationGoal !== "LEAD_GENERATION" || adset.promotedObject) return false;
  return (ads ?? [ad!]).every(creative => !("pageId" in creative) || creative.pageId === nativeLeadForm?.pageId);
}

const referencesSchema = z.record(z.string().regex(/^(campaign|adset|exclusion|(?:image|creative|ad)(?::(?:[1-9]|1[0-9]))?)$/), z.string().min(1).max(256))
  .refine(refs => Object.entries(refs).every(([key, value]) => key.startsWith("image") || vendorIdSchema.safeParse(value).success));
type References = z.infer<typeof referencesSchema>;
type Ad = z.infer<typeof adSchema>;
type Step = { kind: "campaign" | "adset" } | { kind: "image" | "creative" | "ad"; index: number; ad: Ad };
type AdReceipt = { index: number; name: string; id?: string; status: "paused" | "unknown" | "not_created" };
const adsetDispatchSchema = z.strictObject({ adsetName: z.string().max(256).regex(/ \[om:[a-f0-9]{40}\]$/) });
const adDispatchSchema = z.strictObject({ adIndex: z.int().min(0).max(19) });
export type MetaDeploymentResult = CampaignDeploymentReceipt & { references: References; hierarchy: unknown[]; ads?: AdReceipt[] };
const inputSchema = z.strictObject({ context: callContextSchema, operationId: idSchema, connectionId: idSchema, accountId: vendorIdSchema, plan: campaignDeploymentPlanSchema });
type Checked = z.infer<typeof inputSchema> & { dependencies: { dispatch: MetaInstagramDispatch } };
type Deployment = { input: Checked; references: References };
type Reconciliation = Deployment & { record: unknown };
type CreationFailure = { error: import("@open-marketing/contracts").AppError; step: Step };
function stepKey(required: { kind: Step["kind"]; index?: number }): string {
  return required.index ? required.kind + ":" + required.index : required.kind;
}

function plannedAds({ plan }: Pick<Checked, "plan">): Ad[] {
  return plan.ads ?? [plan.ad!];
}
/** Keep the first ad's legacy checkpoint keys so old jobs can still be reconciled. */
function creationSteps(required: Pick<Checked, "plan">): Step[] {
  return plannedAds(required).flatMap((ad, index): Step[] => [
    ...("assetId" in ad ? [{ kind: "image" as const, ad, index }, { kind: "creative" as const, ad, index }] : []),
    ...(index === 0 ? [{ kind: "campaign" as const }, { kind: "adset" as const }] : []),
    { kind: "ad", ad, index },
  ]);
}
const rowSchema = z.object({ id: vendorIdSchema, account_id: vendorIdSchema, configured_status: z.literal("PAUSED"), name: z.string(),
  campaign_id: vendorIdSchema.optional(), adset_id: vendorIdSchema.optional(), objective: z.string().optional(), special_ad_categories: z.array(z.string()).optional(),
  special_ad_category_country: z.array(z.string()).transform(values => [...values].sort()).optional(), authorization_category: z.string().optional(),
  targeting: z.object({ geo_locations: z.strictObject({ countries: z.array(z.string()).optional(),
    zips: z.array(z.object({ key: z.string() })).transform(values => values.sort((a, b) => a.key.localeCompare(b.key))).optional(),
    custom_locations: z.array(z.object({ latitude: z.number(), longitude: z.number(), radius: z.number(), distance_unit: z.string() })).optional(),
    location_types: z.array(z.string()).optional(),
  }).transform(({ location_types: _locationTypes, ...geo }) => geo), age_min: z.number(), age_max: z.number(),
    genders: z.array(z.number()).optional(),
    flexible_spec: z.array(z.object({ interests: z.array(z.object({ id: z.string() })).transform(values => values.sort((a, b) => (a.id < b.id ? -1 : 1))) })).optional(),
    excluded_custom_audiences: z.array(z.object({ id: z.string() })).transform(values => values.sort((a, b) => (a.id < b.id ? -1 : 1))).optional() }).optional(),
  destination_type: z.string().optional(),
  promoted_object: z.union([z.object({ pixel_id: vendorIdSchema, custom_event_type: z.enum(["LEAD", "PURCHASE"]) }),
    z.object({ page_id: vendorIdSchema })]).optional(),
  billing_event: z.string().optional(), optimization_goal: z.string().optional(), daily_budget: z.string().optional(), lifetime_budget: z.string().optional(),
  start_time: z.string().transform(Date.parse).optional(), end_time: z.string().transform(Date.parse).optional(), creative: z.object({ id: vendorIdSchema }).optional() });

/** Execute once within the host's approved job. The checkpoint rejects repeated dispatch intents.
 * Existing creatives must prove the destination; new images must match the reviewed digest.
 * @example await deployCampaignPaused({ ...job, plan: translatedPlan })
 * @complexity Up to 20 ads, each with at most three bounded creates and three reads, plus one form read.
 * Errors stop creation; acknowledged IDs survive checkpoint/readback failure. No retries or rollback.
 */
export async function deployCampaignPaused(required: CampaignDeploymentRequired, optional?: CallOptions): Promise<Outcome<MetaDeploymentResult>> {
  const checked = checkInput({ input: required });
  if (!checked.ok) return checked;
  const saved = required.saved;
  const refs = parse({ schema: referencesSchema, input: saved.references });
  if (!refs.ok) return refs;
  if (Object.keys(refs.value).length > 0 || saved.record !== null) return readCampaignDeployment(required, optional);
  return createDeployment({ input: checked.value, references: {}, job: required }, optional);
}

async function createDeployment(required: Deployment & { job: CampaignDeploymentRequired }, optional?: CallOptions): Promise<Outcome<MetaDeploymentResult>> {
  const { input, references, job } = required;
  const destination = await verifyDestinations({ input }, optional);
  if (!destination.ok) return destination;
  if (input.plan.savedAudienceExclusion) {
    const exclusion = await populateSavedExclusion({ job, references,
      request: (request, options) => graph({ input, ...request }, options) }, optional);
    if (!exclusion.ok) return exclusion;
  }
  for (const step of creationSteps(input)) {
    const result = await createStep({ input: { ...input, checkpoint: job.checkpoint }, step, references, job }, optional);
    if (!result.ok) return failedCreation({ input, references, record: null, failed: { error: result.error, step } }, optional);
  }
  return readDeployment({ input, references, record: null }, optional);
}

/** Meta runs its field checks and creates nothing. Without exactly this parameter the same POST creates a campaign.
 * https://developers.facebook.com/docs/marketing-api/reference/ad-account/campaigns/ */
const validationOnly = { execution_options: ["validate_only"] } as const;
const notChecked: CampaignValidateOutput = { status: "unsupported", notValidated: ["campaign", "adset", "creative", "ad"] };
const campaignChecked: CampaignValidateOutput = { status: "validated", validated: ["campaign"], notValidated: ["adset", "creative", "ad"] };
/** Only these say the plan itself is wrong (or the owner stopped). Anything else means the check could not run. */
const planProblems: readonly AppError["code"][] = ["invalid_input", "conflict", "cancelled"];

/** A read may be asked for by a server task, which names its service instead of a principal. */
function callContext({ context }: { context: CallContext | ServiceContext }): CallContext {
  if ("principal" in context) return context;
  const { serviceId, ...trace } = context;
  return { ...trace, principal: { kind: "service", serviceId } };
}

/** Ask Meta to check the campaign level of a launch plan. No journal, no retries, nothing is created.
 * An unavailable check answers `unsupported` so that it never blocks a launch.
 * @example await validateCampaignDeployment({ dependencies, call }, { signal })
 * @complexity At most 21 bounded reads and one POST. */
export async function validateCampaignDeployment(required: { dependencies: PluginCapabilityDependencies; call: Parameters<PluginCapability<"campaign.validate.v1">>[0] }, optional?: CallOptions): Promise<Outcome<CampaignValidateOutput>> {
  const { call, dependencies } = required;
  const input = campaignValidateInputSchema.safeParse(call.input);
  if (!input.success) return failure({ code: "invalid_input", message: "Invalid Meta validation input" });
  const context = callContext(call);
  const checked = checkInput({ input: { context, ...call.connection, operationId: input.data.operationId, plan: input.data.plan, dependencies } });
  if (!checked.ok) return checked;
  const destination = await verifyDestinations({ input: checked.value }, optional);
  if (!destination.ok) return uncheckedOrRejected(destination);
  return dryRunCampaign({ input: checked.value }, optional);
}

/** The one POST of a check: creation's exact campaign body, still PAUSED, marked validate-only. */
async function dryRunCampaign(required: { input: Checked }, optional?: CallOptions): Promise<Outcome<CampaignValidateOutput>> {
  const { input } = required;
  const body = { ...creationBody({ input, step: { kind: "campaign" }, references: {} }), ...validationOnly };
  const reply = await graph({ input, method: "POST", path: `act_${input.accountId}/campaigns`, parameters: form({ body }) }, { ...optional, effect: "read" });
  if (!reply.ok) return uncheckedOrRejected(reply);
  const answer = z.object({ success: z.unknown().optional(), id: z.unknown().optional() }).safeParse(reply.value);
  if (!answer.success) return { ok: true, value: notChecked };
  if (answer.data.id !== undefined) return failure({ code: "conflict", message: `Meta answered a check with campaign ${String(answer.data.id).slice(0, 64)}. A paused campaign may have been created; look for it in Ads Manager before launching.` });
  return { ok: true, value: answer.data.success === true ? campaignChecked : notChecked };
}

function uncheckedOrRejected(reply: Extract<Outcome<unknown>, { ok: false }>): Outcome<CampaignValidateOutput> {
  return planProblems.includes(reply.error.code) ? platformRefusal(reply) : { ok: true, value: notChecked };
}

const refusalReply = z.object({ vendorError: z.object({ httpStatus: z.number().int().min(400).max(499).refine(status => status !== 408), subcode: z.number().optional(), message: z.string() }) });

/** A 4xx answer to a check is Meta refusing the request: nothing was created, and Meta's reason (already redacted
 * by the transport) can be shown. An unreadable or unclear answer is returned unchanged. */
function platformRefusal(reply: Extract<Outcome<unknown>, { ok: false }>): Extract<Outcome<unknown>, { ok: false }> {
  let body: unknown;
  try { body = JSON.parse(reply.error.message); } catch { /* Preserve the original platform failure when it has no structured body. */ return reply; }
  const refusal = refusalReply.safeParse(body);
  if (!refusal.success) return reply;
  const { subcode, message } = refusal.data.vendorError;
  return { ok: false, error: { ...reply.error, reason: "platform_refused", message: receiptFix({ subcode, fallback: message }) } };
}

/** Validate the shared form once, then prove each existing creative before any write or checkpoint. */
async function verifyDestinations({ input }: { input: Checked }, optional?: CallOptions): Promise<Outcome<void>> {
  const leadForm = input.plan.nativeLeadForm;
  if (leadForm) {
    const response = await graph({ input, method: "GET", path: leadForm.formId, parameters: { fields: "id,page_id,name,status" } }, optional);
    if (!response.ok) return response;
    const row = z.object({ id: vendorIdSchema, page_id: vendorIdSchema, name: z.string().max(500), status: z.literal("ACTIVE") }).safeParse(response.value);
    if (!row.success || row.data.id !== leadForm.formId || row.data.page_id !== leadForm.pageId || row.data.name !== leadForm.formName)
      return failure({ code: "conflict", message: "The selected lead form is inactive or its name or page changed." });
  }
  for (const ad of plannedAds(input)) {
    const destination = await verifyDestination({ input, ad }, optional);
    if (!destination.ok) return destination;
  }
  return { ok: true, value: undefined };
}

const creativeStory = z.object({ page_id: vendorIdSchema.nullish(), link_data: z.object({ link: z.string(),
  child_attachments: z.undefined().optional(), call_to_action: z.object({ value: z.object({ lead_gen_form_id: vendorIdSchema.nullish() }).nullish() }).nullish(),
}) });

function matchesForm({ story, leadForm }: { story: z.infer<typeof creativeStory>; leadForm: Checked["plan"]["nativeLeadForm"] }) {
  const formId = story.link_data.call_to_action?.value?.lead_gen_form_id;
  if (!leadForm) return formId == null;
  return formId === leadForm.formId && story.page_id === leadForm.pageId;
}

/** Prove ownership and the immutable single-link destination before any writes. */
async function verifyDestination(required: { input: Checked; ad: Ad }, optional?: CallOptions): Promise<Outcome<void>> {
  const { input, ad } = required;
  if (!("creativeId" in ad)) return { ok: true, value: undefined };
  const response = await graph({ input, method: "GET", path: ad.creativeId, parameters: { fields: "id,account_id,object_story_spec,asset_feed_spec" } }, optional);
  if (!response.ok) return response;
  const creative = z.object({ id: vendorIdSchema, account_id: vendorIdSchema, asset_feed_spec: z.undefined().optional(),
    object_story_spec: creativeStory,
  }).safeParse(response.value);
  if (!creative.success || creative.data.id !== ad.creativeId || creative.data.account_id !== input.accountId || creative.data.object_story_spec.link_data.link !== ad.destinationUrl)
    return failure({ code: "conflict", message: "Meta creative cannot verify the requested destination" });
  if (!matchesForm({ story: creative.data.object_story_spec, leadForm: input.plan.nativeLeadForm }))
    return failure({ code: "conflict", message: "The creative does not use the reviewed lead form destination." });
  return { ok: true, value: undefined };
}

/** One fixed step: journal intent and acknowledged ID before its successor. O(1) bounded I/O. */
async function createStep(required: { input: Checked & Pick<CampaignDeploymentRequired, "checkpoint">; step: Step; references: References; job: CampaignDeploymentRequired }, optional?: CallOptions): Promise<Outcome<void>> {
  const { input, step, references } = required;
  const key = stepKey(step);
  if (optional?.signal?.aborted || !await checkpoint({ input, step, phase: "dispatch", references })) return failure({ code: "unavailable", message: "Meta checkpoint incomplete" });
  const response = step.kind === "image" && "assetId" in step.ad
    ? await uploadAdImage({ job: required.job, assetId: step.ad.assetId, digest: step.ad.digest }, optional)
    : await graph({ input, method: "POST", path: `act_${input.accountId}/${{ image: "adimages", creative: "adcreatives", campaign: "campaigns", adset: "adsets", ad: "ads" }[step.kind]}`, parameters: form({ body: creationBody({ input, step, references }) }) }, optional);
  if (!response.ok) return response;
  const ack = (step.kind === "image" ? z.string().min(1).max(256) : z.object({ id: vendorIdSchema }).transform(value => value.id)).safeParse(response.value);
  if (!ack.success || duplicateId({ references, step, id: ack.data })) return failure({ code: "protocol_mismatch", message: "Meta acknowledgement incomplete" });
  references[key] = ack.data;
  if (!await checkpoint({ input, step, phase: "acknowledged", references })) return failure({ code: "unavailable", message: "Meta checkpoint incomplete" });
  return { ok: true, value: undefined };
}

/** Reconcile saved IDs and a marked, attempted ad set using GET only.
 * @complexity At most 23 bounded reads; never retries or continues creation.
 */
export async function readCampaignDeployment(required: CampaignDeploymentRequired, optional?: CallOptions): Promise<Outcome<MetaDeploymentResult>> {
  const checked = checkInput({ input: required });
  if (!checked.ok) return checked;
  const refs = parse({ schema: referencesSchema, input: required.saved.references });
  if (!refs.ok) return refs;
  return readDeployment({ input: checked.value, references: refs.value, record: required.saved.record }, optional);
}

function duplicateId(required: { references: References; step: Step; id: string }): boolean {
  // Reusing the same image bytes can legitimately return the same image hash.
  return required.step.kind !== "image" && Object.entries(required.references)
    .some(([key, value]) => !key.startsWith("image") && value === required.id);
}

async function failedCreation(required: Reconciliation & { failed: CreationFailure }, optional?: CallOptions) {
  if (required.input.plan.ads) return readDeployment(required, optional);
  return receipt({ references: required.references, failed: required.failed });
}

/** Read every known ad ID even if an earlier read or create failed. Never continue creating. */
async function readDeployment(required: Reconciliation & { failed?: CreationFailure }, optional?: CallOptions): Promise<Outcome<MetaDeploymentResult>> {
  const { input, references, failed } = required;
  const hierarchy: unknown[] = [];
  for (const kind of ["campaign", "adset"] as const) {
    const row = await readParent({ ...required, kind }, optional);
    if (row.ok) {
      references[kind] = row.value.id;
      hierarchy.push(row.value);
    } else if (!input.plan.ads) return receipt({ references, hierarchy });
  }
  const rows = await readAds(required, optional);
  const complete = hierarchy.length === 2 && rows.ads.every(ad => ad.status === "paused");
  return receipt({ references, failed, hierarchy: [...hierarchy, ...rows.hierarchy],
    ads: input.plan.ads && rows.ads, status: complete && !failed ? "acknowledged" : "unknown" });
}

function readParent(required: Reconciliation & { kind: "campaign" | "adset" }, optional?: CallOptions) {
  const { kind, references } = required;
  return kind === "adset" && !references.adset
    ? recoverAdset(required, optional) : readStep({ ...required, step: { kind } }, optional);
}

async function readAds(required: Reconciliation & { failed?: CreationFailure }, optional?: CallOptions) {
  const { input, references, failed } = required;
  const hierarchy: unknown[] = [];
  const ads: AdReceipt[] = [];
  const attempted = adDispatchSchema.safeParse(required.record).data?.adIndex;
  const failedAd = failed?.step.kind === "ad" && !vendorRejection({ failed }) ? failed.step.index : undefined;
  for (const [index, ad] of plannedAds(input).entries()) {
    const step = { kind: "ad" as const, index, ad };
    const id = references[stepKey(step)];
    const row = await readStep({ input, step, references }, optional);
    if (row.ok) hierarchy.push(row.value);
    const paused = row.ok && await creativeEvidence({ input, step, references }, optional);
    ads.push({ index, name: ad.name, ...(id && { id }),
      status: paused ? "paused" : adAbsence({ id, index, attempted, failedAd }) });
  }
  return { hierarchy, ads };
}

async function creativeEvidence(required: Parameters<typeof hasPoliticalLabel>[0], optional?: CallOptions): Promise<boolean> {
  if (!await hasPoliticalLabel(required, optional)) return false;
  const { input, step, references } = required;
  if (!input.plan.nativeLeadForm) return true;
  if ("creativeId" in step.ad) return (await verifyDestination({ input, ad: step.ad }, optional)).ok;
  const id = references[stepKey({ kind: "creative", index: step.index })];
  if (!id) return false;
  const response = await graph({ input, method: "GET", path: id, parameters: { fields: "id,account_id,object_story_spec" } }, optional);
  if (!response.ok) return false;
  const row = z.object({ id: vendorIdSchema, account_id: vendorIdSchema, object_story_spec: creativeStory }).safeParse(response.value);
  return row.success && row.data.id === id && row.data.account_id === input.accountId
    && row.data.object_story_spec.link_data.link === step.ad.destinationUrl
    && matchesForm({ story: row.data.object_story_spec, leadForm: input.plan.nativeLeadForm });
}

/** A political ad counts only when its creative reads back with the authorization label. */
async function hasPoliticalLabel(required: { input: Checked; step: Extract<Step, { index: number }>; references: References }, optional?: CallOptions): Promise<boolean> {
  const { input, step, references } = required;
  if (!isPolitical(input.plan)) return true;
  const id = references[stepKey({ kind: "creative", index: step.index })];
  if (!id) return false;
  const response = await graph({ input, method: "GET", path: id, parameters: { fields: "id,account_id,authorization_category" } }, optional);
  if (!response.ok) return false;
  const row = rowSchema.pick({ id: true, account_id: true, authorization_category: true }).safeParse(response.value);
  return row.success && row.data.id === id && row.data.account_id === input.accountId && row.data.authorization_category === "POLITICAL";
}
function adAbsence({ id, index, attempted, failedAd }: { id?: string; index: number; attempted?: number; failedAd?: number }): AdReceipt["status"] {
  return id || index === attempted || index === failedAd ? "unknown" : "not_created";
}

const incompleteReadback = { ok: false as const, error: {
  code: "protocol_mismatch" as const, message: "Meta deployment readback incomplete", retryable: false,
} };
const adsetPageLimit = 25;
const adsetPageSchema = z.object({
  data: z.array(z.object({ id: vendorIdSchema, name: z.string().max(256) })).max(adsetPageLimit),
  paging: z.object({ next: z.never().optional() }).optional(),
  error: z.never().optional(),
});

/** Search the verified campaign's bounded child list, then check the unique match against the exact plan. */
async function recoverAdset(required: { input: Checked; references: References; record: unknown }, optional?: CallOptions) {
  const { input, references } = required;
  const dispatch = adsetDispatchSchema.safeParse(required.record);
  if (!dispatch.success || !references.campaign || dispatch.data.adsetName !== input.plan.adset.name) return incompleteReadback;
  const response = await graph({ input, method: "GET", path: references.campaign + "/adsets", parameters: { fields: "id,name", limit: String(adsetPageLimit) } }, optional);
  if (!response.ok) return incompleteReadback;
  const page = adsetPageSchema.safeParse(response.value);
  if (!page.success) return incompleteReadback;
  const matches = page.data.data.filter(row => row.name === dispatch.data.adsetName);
  if (matches.length !== 1 || Object.values(references).includes(matches[0].id)) return incompleteReadback;
  return readStep({ input, step: { kind: "adset" }, references: { ...references, adset: matches[0].id } }, optional);
}

/** Verify one scoped row against its fixed creation payload; missing evidence denies. O(b). */
async function readStep(required: { input: Checked; step: Step; references: References }, optional?: CallOptions): Promise<Outcome<z.infer<typeof rowSchema>>> {
  const { input, step, references } = required;
  const id = references[stepKey(step)];
  if (!id || optional?.signal?.aborted) return incompleteReadback;
  if (step.kind === "adset" && input.plan.savedAudienceExclusion && !references.exclusion) return incompleteReadback;
  const expected = observedFields({ body: creationBody({ input, step, references }) });
  const response = await graph({ input, method: "GET", path: id, parameters: { fields: ["id", "account_id", "configured_status", ...Object.keys(expected)].join(",") } }, optional);
  if (!response.ok) return incompleteReadback;
  const row = rowSchema.safeParse(response.value);
  if (!row.success || row.data.id !== id || row.data.account_id !== input.accountId) return incompleteReadback;
  if (!Object.entries(expected).every(([key, value]) => isDeepStrictEqual(row.data[key as keyof typeof row.data], value))) return incompleteReadback;
  return { ok: true, value: row.data };
}

/** Parse the complete snapshot before checkpoint/credentials; the server dispatch owns authority. O(b), <=64KiB. */
function checkInput(required: { input: Pick<CampaignDeploymentRequired, "context" | "operationId" | "connectionId" | "accountId" | "plan" | "dependencies"> }): Outcome<Checked> {
  const input = required.input;
  const bounded = boundedJson({ input: { context: input.context, operationId: input.operationId, connectionId: input.connectionId, accountId: input.accountId, plan: input.plan }, maxBytes: 65536 });
  if (!bounded.ok) return bounded;
  const parsed = parse({ schema: inputSchema, input: bounded.value, explain: true });
  if (!parsed.ok) return parsed;
  const configuration = pluginConfigurationSchema.safeParse(input.dependencies.configuration);
  if (!configuration.success) return failure({ code: "invalid_input", message: "Invalid deployment configuration" });
  const binding = configuration.data;
  if (!isDeepStrictEqual({ connectionId: binding.connectionId, accountId: binding.accountId, scope: binding.scope }, { connectionId: input.connectionId, accountId: input.accountId, scope: parsed.value.context.scope })) return failure({ code: "forbidden", message: "Deployment binding mismatch" });
  const configured = createConfiguredDispatch(input.dependencies);
  if (!configured.ok) return configured;
  return { ok: true, value: { ...parsed.value, dependencies: { dispatch: configured.value.dispatch } } };
}
/** Fixed actual Graph fields, never the proposed hosted MCP command payload. O(p), p<=200 locations. */
function creationBody(required: { input: Checked; step: Step; references: References }): Record<string, unknown> {
  const { input, step, references } = required;
  if (step.kind === "campaign") return { name: input.plan.campaign.name, objective: input.plan.campaign.objective, special_ad_categories: input.plan.campaign.specialAdCategories, ...(input.plan.campaign.specialAdCategoryCountry && { special_ad_category_country: input.plan.campaign.specialAdCategoryCountry }), is_adset_budget_sharing_enabled: false, status: "PAUSED" };
  if (step.kind === "creative" && "assetId" in step.ad) return creativeBody({ ad: step.ad, image: references[stepKey({ kind: "image", index: step.index })], name: input.plan.campaign.name, political: isPolitical(input.plan), leadForm: input.plan.nativeLeadForm });
  if (step.kind === "ad") return { name: step.ad.name, adset_id: references.adset,
    creative: { creative_id: "creativeId" in step.ad ? step.ad.creativeId : references[stepKey({ kind: "creative", index: step.index })] }, status: "PAUSED" };
  return adsetBody({ input, references });
}
function creativeBody(required: { ad: Extract<Ad, { assetId: unknown }>; image?: string; name: string; political: boolean; leadForm: Checked["plan"]["nativeLeadForm"] }): Record<string, unknown> {
  const { ad, image, name, political, leadForm } = required;
  return { name: name + " creative", ...(political && { authorization_category: "POLITICAL" }), object_story_spec: { page_id: ad.pageId, instagram_user_id: ad.instagramUserId,
    link_data: { call_to_action: { type: ad.callToAction, value: { link: ad.link, ...(leadForm && { lead_gen_form_id: leadForm.formId }) } }, image_hash: image, link: ad.link, message: ad.message, ...(ad.headline ? { name: ad.headline } : {}), ...(ad.description ? { description: ad.description } : {}) } } };
}
function adsetBody(required: { input: Checked; references: References }): Record<string, unknown> {
  const command = required.input.plan.adset;
  const { age_min, age_max, excluded_custom_audiences, genders, flexible_spec, ...geo_locations } = command.targeting;
  const exclusions = excludedAudiences({ saved: required.references.exclusion, typed: excluded_custom_audiences });
  const filters = { ...(genders && { genders }), ...(flexible_spec && { flexible_spec }) };
  // Automatic audience expansion would turn the reviewed filters into suggestions.
  const fixedAudience = !command.targeting.zips || genders !== undefined || flexible_spec !== undefined;
  return { name: command.name, campaign_id: required.references.campaign, status: "PAUSED", bid_strategy: "LOWEST_COST_WITHOUT_CAP", billing_event: command.billingEvent, optimization_goal: command.optimizationGoal,
    ...promotionFields({ plan: required.input.plan }), ...budgetFields(command), start_time: new Date(command.schedule.start).toISOString(), end_time: new Date(command.schedule.end).toISOString(),
    targeting: { geo_locations, age_min, age_max, ...filters, ...(exclusions.length > 0 && { excluded_custom_audiences: exclusions }), ...(fixedAudience ? { targeting_automation: { advantage_audience: 0 } } : {}) } };
}
function excludedAudiences({ saved, typed = [] }: { saved?: string; typed?: { id: string }[] }): { id: string }[] {
  return saved ? [...typed, { id: saved }].sort((left, right) => left.id < right.id ? -1 : 1) : typed;
}
function promotionFields({ plan }: { plan: Checked["plan"] }) {
  if (plan.nativeLeadForm) return { destination_type: "ON_AD", promoted_object: { page_id: plan.nativeLeadForm.pageId } };
  return plan.adset.promotedObject ? { promoted_object: plan.adset.promotedObject } : {};
}
/** Redact thrown journal faults; an append failure always stops creation. O(1) I/O. */
async function checkpoint(required: { input: Checked & Pick<CampaignDeploymentRequired, "checkpoint">; step: Step; phase: "dispatch" | "acknowledged"; references: References }): Promise<boolean> {
  const { input, step, phase, references } = required;
  const record = phase === "dispatch" ? dispatchRecord({ input, step }) : undefined;
  try { return (await input.checkpoint({ step: stepKey(step), phase, references: { ...references }, ...(record && { record }) })).ok; }
  catch { /* Only a confirmed checkpoint permits the next deployment step. */ return false; }
}
function dispatchRecord({ input, step }: { input: Checked; step: Step }) {
  if (step.kind === "ad" && input.plan.ads) return { adIndex: step.index };
  if (step.kind !== "adset") return undefined;
  const marker = adsetDispatchSchema.safeParse({ adsetName: input.plan.adset.name });
  return marker.data;
}
/** Normalize vendor read fields without accepting absent schedule or creative evidence. O(1). */
function observedFields(required: { body: Record<string, unknown> }): Record<string, unknown> {
  const { status: _status, bid_strategy: _bidStrategy, is_adset_budget_sharing_enabled: _sharing, ...expected } = required.body;
  if (expected.targeting) { const { targeting_automation: _automation, ...targeting } = expected.targeting as Record<string, unknown>; expected.targeting = targeting; }
  if (expected.start_time) expected.start_time = Date.parse(String(expected.start_time));
  if (expected.end_time) expected.end_time = Date.parse(String(expected.end_time));
  if (expected.creative) expected.creative = { id: (expected.creative as { creative_id: string }).creative_id };
  if (expected.special_ad_category_country) expected.special_ad_category_country = [...expected.special_ad_category_country as string[]].sort();
  return expected;
}
function form(required: { body: Record<string, unknown> }): Record<string, string> { return Object.fromEntries(Object.entries(required.body).map(([key, value]) => [key, typeof value === "string" ? value : JSON.stringify(value)])); }
/** Host dispatch owns per-fetch final authority and audit. Exceptions never erase saved IDs. O(b). */
async function graph(required: { input: Checked; method: "GET" | "POST"; path: string; parameters: Record<string, string> }, optional?: CallOptions & { effect?: "read" }): Promise<Outcome<unknown>> {
  const { input } = required;
  if (optional?.signal?.aborted) return failure({ code: "cancelled", message: "Meta deployment cancelled" });
  try { return await input.dependencies.dispatch({ context: input.context, operationId: input.operationId, connectionId: input.connectionId, timeoutMs: 15000,
    effect: { operationId: input.operationId, connectionId: input.connectionId, accountId: input.accountId, effects: [optional?.effect ?? (required.method === "GET" ? "read" : "write")], argumentsDigest: digest({ value: { plan: input.plan, operationId: input.operationId, apiVersion: adsGraphVersion } }), moneyExposure: null, requiredLimit: null },
    request: { method: required.method, endpoint: `https://graph.facebook.com/${adsGraphVersion}/` + required.path, parameters: required.parameters } }, optional); }
  catch { return failure({ code: "unavailable", message: "Meta deployment outcome unknown" }); }
}
/** Retain known IDs on uncertainty and include a per-ad observation for multi-ad plans. */
function receipt(required: { references: References; hierarchy?: unknown[]; status?: MetaDeploymentResult["status"]; failed?: CreationFailure; ads?: AdReceipt[] }): Outcome<MetaDeploymentResult> {
  const { references, ads } = required;
  const rejection = vendorRejection(required);
  const adIds = ads ? ads.flatMap(ad => ad.id ? [ad.id] : []) : [references.ad];
  return { ok: true, value: { state: "paused", status: required.status ?? "unknown", ...rejection, references: { ...references },
    entityIds: [references.campaign, references.adset, ...adIds].filter((id): id is string => id !== undefined),
    hierarchy: required.hierarchy ?? [], ...(ads && { ads }) } };
}

function vendorRejection({ failed }: { failed?: CreationFailure }) {
  if (!failed) return undefined;
  try {
    const parsed = z.object({ vendorError: z.object({ httpStatus: z.number(), code: z.number().optional(), subcode: z.number().optional(), message: z.string().max(300) }) }).safeParse(JSON.parse(failed.error.message));
    if (parsed.success) return { creation: "not_created", failedStep: stepKey(failed.step),
      vendorError: { ...parsed.data.vendorError, message: receiptFix({ subcode: parsed.data.vendorError.subcode, fallback: parsed.data.vendorError.message }) } };
  } catch { /* Non-Graph failures remain unknown. */ }
}
/** Shared plain fixes for the two observed setup failures; preserve other bounded transport errors. */
function receiptFix(required: { subcode?: number; fallback: string }): string {
  if (required.subcode === 1359188) return paymentFix;
  if (required.subcode === 1885183) return appLiveFix;
  return required.fallback;
}
