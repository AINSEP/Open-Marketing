import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import { callContextSchema, pluginConfigurationSchema, idSchema, digestSchema } from "@open-marketing/contracts";
import type { CampaignDeploymentRequired, CampaignDeploymentReceipt, CallOptions, Outcome } from "@open-marketing/contracts";
import { commandSchema, vendorIdSchema } from "./commands.js";
import { boundedJson, digest, failure, parse } from "./boundary.js";
import type { MetaInstagramDispatch } from "./instagram.js";
import { paymentFix, appLiveFix } from "./connection-doctor.js";
import { uploadAdImage } from "./ad-image.js";
import { adsGraphVersion, createConfiguredDispatch } from "./instagram-fetch.js";

const targetingSchema = z.strictObject({
  countries: commandSchema.options[1].shape.targeting.shape.countries.optional(),
  zips: z.array(z.strictObject({ key: z.string().min(1).max(64) })).min(1).max(200).optional(),
  custom_locations: z.array(z.strictObject({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180),
    radius: z.number().min(1).max(80), distance_unit: z.literal("kilometer") })).length(1).optional(),
  age_min: commandSchema.options[1].shape.targeting.shape.age_min,
  age_max: commandSchema.options[1].shape.targeting.shape.age_max,
}).refine(value => [value.countries, value.zips, value.custom_locations].filter(item => item !== undefined).length === 1 && value.age_min <= value.age_max);

/** Closed website traffic/leads/sales plan with one geography and an explicit destination.
 * Parent slots cannot name arbitrary substitution paths; parsing enforces geography exclusivity.
 */
const existingAdSchema = commandSchema.options[2].extend({ adsetId: z.strictObject({ from: z.literal("adset") }), destinationUrl: z.url({ protocol: /^https?$/ }).max(2048) });
/** Meta button types this plugin builds; core sends neutral values mapped in campaign-translation. */
export const metaCallToActions = ["LEARN_MORE", "SIGN_UP", "SHOP_NOW", "CONTACT_US", "BOOK_NOW", "DOWNLOAD", "SUBSCRIBE", "GET_QUOTE"] as const;
const imageAdSchema = existingAdSchema.omit({ creativeId: true }).extend({ assetId: idSchema, digest: digestSchema, pageId: vendorIdSchema, instagramUserId: vendorIdSchema, callToAction: z.enum(metaCallToActions), message: z.string().min(1).max(5000), headline: z.string().min(1).max(255).optional(), description: z.string().min(1).max(255).optional(), link: z.url({ protocol: /^https?$/ }).max(2048) });
export const campaignDeploymentPlanSchema = z.strictObject({
  campaign: commandSchema.options[0].extend({ objective: z.enum(["OUTCOME_TRAFFIC", "OUTCOME_LEADS", "OUTCOME_SALES"]), specialAdCategories: z.array(z.never()).max(0) }),
  adset: commandSchema.options[1].extend({ campaignId: z.strictObject({ from: z.literal("campaign") }), targeting: targetingSchema, schedule: commandSchema.options[1].shape.schedule.unwrap(), optimizationGoal: z.enum(["LINK_CLICKS", "OFFSITE_CONVERSIONS"]), promotedObject: z.strictObject({ pixel_id: vendorIdSchema, custom_event_type: z.enum(["LEAD", "PURCHASE"]) }).optional() }),
  ad: z.union([existingAdSchema, imageAdSchema.refine(value => value.link === value.destinationUrl)]),
}).refine(value => {
  if (value.campaign.objective === "OUTCOME_TRAFFIC") return value.adset.optimizationGoal === "LINK_CLICKS" && value.adset.promotedObject === undefined;
  const event = value.campaign.objective === "OUTCOME_LEADS" ? "LEAD" : "PURCHASE";
  return value.adset.optimizationGoal === "OFFSITE_CONVERSIONS" && value.adset.promotedObject?.custom_event_type === event;
});
const referencesSchema = z.strictObject({ image: z.string().min(1).max(256).optional(), creative: vendorIdSchema.optional(), campaign: vendorIdSchema.optional(), adset: vendorIdSchema.optional(), ad: vendorIdSchema.optional() });
type References = z.infer<typeof referencesSchema>;
const adsetDispatchSchema = z.strictObject({ adsetName: z.string().max(256).regex(/ \[om:[a-f0-9]{40}\]$/) });
export type MetaDeploymentResult = CampaignDeploymentReceipt & { references: References; hierarchy: unknown[] };
const inputSchema = z.strictObject({ context: callContextSchema, operationId: idSchema, connectionId: idSchema, accountId: vendorIdSchema, plan: campaignDeploymentPlanSchema });
type Checked = z.infer<typeof inputSchema> & { dependencies: { dispatch: MetaInstagramDispatch } };
const rowSchema = z.object({ id: vendorIdSchema, account_id: vendorIdSchema, configured_status: z.literal("PAUSED"), name: z.string(),
  campaign_id: vendorIdSchema.optional(), adset_id: vendorIdSchema.optional(), objective: z.string().optional(), special_ad_categories: z.array(z.string()).optional(),
  targeting: z.object({ geo_locations: z.strictObject({ countries: z.array(z.string()).optional(),
    zips: z.array(z.object({ key: z.string() })).transform(values => values.sort((a, b) => a.key.localeCompare(b.key))).optional(),
    custom_locations: z.array(z.object({ latitude: z.number(), longitude: z.number(), radius: z.number(), distance_unit: z.string() })).optional(),
    location_types: z.array(z.string()).optional(),
  }).transform(({ location_types: _locationTypes, ...geo }) => geo), age_min: z.number(), age_max: z.number() }).optional(),
  promoted_object: z.object({ pixel_id: vendorIdSchema, custom_event_type: z.enum(["LEAD", "PURCHASE"]) }).optional(),
  billing_event: z.string().optional(), optimization_goal: z.string().optional(), daily_budget: z.string().optional(),
  start_time: z.string().transform(Date.parse).optional(), end_time: z.string().transform(Date.parse).optional(), creative: z.object({ id: vendorIdSchema }).optional() });

/** Execute once within the host's approved job. The checkpoint rejects repeated dispatch intents.
 * Existing creatives must prove the destination; new images must match the reviewed digest.
 * @example await deployCampaignPaused({ ...job, plan: translatedPlan })
 * @complexity At most five sequential creates and four reads, each bounded by the guarded transport.
 * Errors stop creation; acknowledged IDs survive checkpoint/readback failure. No retries or rollback.
 */
export async function deployCampaignPaused(required: CampaignDeploymentRequired, optional?: CallOptions): Promise<Outcome<MetaDeploymentResult>> {
  const checked = checkInput({ input: required });
  if (!checked.ok) return checked;
  const saved = required.saved;
  const refs = parse({ schema: referencesSchema, input: saved.references });
  if (!refs.ok) return refs;
  if (Object.keys(refs.value).length > 0 || saved.record !== null) return readCampaignDeployment(required, optional);
  const destination = await verifyDestination({ input: checked.value }, optional);
  if (!destination.ok) return destination;
  const input = { ...checked.value, checkpoint: required.checkpoint };
  const references: References = {};
  const steps = "creativeId" in input.plan.ad ? ["campaign", "adset", "ad"] as const : ["image", "creative", "campaign", "adset", "ad"] as const;
  for (const step of steps) {
    const result = await createStep({ input, step, references, job: required }, optional);
    if (!result.ok) return receipt({ references, error: result.error, step });
  }
  return readCampaignDeployment({ ...required, saved: { references, record: null } }, optional);
}

/** Prove ownership and the immutable single-link destination; unsupported creative forms conflict.
 * @complexity One bounded GET, O(b) parsing time/space; never checkpoints or writes.
 */
async function verifyDestination(required: { input: Checked }, optional?: CallOptions): Promise<Outcome<void>> {
  const { input } = required;
  if (!("creativeId" in input.plan.ad)) return { ok: true, value: undefined };
  const response = await graph({ input, method: "GET", path: input.plan.ad.creativeId, parameters: { fields: "account_id,object_story_spec,asset_feed_spec" } }, optional);
  if (!response.ok) return response;
  const creative = z.object({ account_id: vendorIdSchema, asset_feed_spec: z.undefined().optional(),
    object_story_spec: z.object({ link_data: z.object({ link: z.string(), child_attachments: z.undefined().optional() }) }),
  }).safeParse(response.value);
  if (!creative.success || creative.data.account_id !== input.accountId || creative.data.object_story_spec.link_data.link !== input.plan.ad.destinationUrl) return failure({ code: "conflict", message: "Meta creative cannot verify the requested destination" });
  return { ok: true, value: undefined };
}

/** One fixed step: journal intent and acknowledged ID before its successor. O(1) bounded I/O. */
async function createStep(required: { input: Checked & Pick<CampaignDeploymentRequired, "checkpoint">; step: keyof References; references: References; job: CampaignDeploymentRequired }, optional?: CallOptions): Promise<Outcome<void>> {
  const { input, step, references } = required;
  if (optional?.signal?.aborted || !await checkpoint({ input, step, phase: "dispatch", references })) return failure({ code: "unavailable", message: "Meta checkpoint incomplete" });
  const response = step === "image" && "assetId" in input.plan.ad
    ? await uploadAdImage({ job: required.job, assetId: input.plan.ad.assetId, digest: input.plan.ad.digest }, optional)
    : await graph({ input, method: "POST", path: `act_${input.accountId}/${{ image: "adimages", creative: "adcreatives", campaign: "campaigns", adset: "adsets", ad: "ads" }[step]}`, parameters: form({ body: creationBody({ input, step, references }) }) }, optional);
  if (!response.ok) return response;
  const ack = (step === "image" ? z.string().min(1).max(256) : z.object({ id: vendorIdSchema }).transform(value => value.id)).safeParse(response.value);
  if (!ack.success || Object.values(references).includes(ack.data)) return failure({ code: "protocol_mismatch", message: "Meta acknowledgement incomplete" });
  references[step] = ack.data;
  if (!await checkpoint({ input, step, phase: "acknowledged", references })) return failure({ code: "unavailable", message: "Meta checkpoint incomplete" });
  return { ok: true, value: undefined };
}

/** Reconcile saved IDs and a marked, attempted ad set using GET only.
 * @complexity At most four bounded reads; never retries or continues creation.
 */
export async function readCampaignDeployment(required: CampaignDeploymentRequired, optional?: CallOptions): Promise<Outcome<MetaDeploymentResult>> {
  const checked = checkInput({ input: required });
  if (!checked.ok) return checked;
  const refs = parse({ schema: referencesSchema, input: required.saved.references });
  if (!refs.ok) return refs;
  const input = checked.value;
  const references = refs.value;
  const hierarchy: unknown[] = [];
  for (const step of ["campaign", "adset", "ad"] as const) {
    const row = step === "adset" && !references.adset
      ? await recoverAdset({ input, references, record: required.saved.record }, optional)
      : await readStep({ input, step, references }, optional);
    if (!row.ok) return receipt({ references, hierarchy });
    references[step] = row.value.id;
    hierarchy.push(row.value);
  }
  return receipt({ references, hierarchy, status: "acknowledged" });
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
  return readStep({ input, step: "adset", references: { ...references, adset: matches[0].id } }, optional);
}

/** Verify one scoped row against its fixed creation payload; missing evidence denies. O(b). */
async function readStep(required: { input: Checked; step: "campaign" | "adset" | "ad"; references: References }, optional?: CallOptions): Promise<Outcome<z.infer<typeof rowSchema>>> {
  const { input, step, references } = required;
  const id = references[step];
  if (!id || optional?.signal?.aborted) return incompleteReadback;
  const expected = observedFields({ body: creationBody({ input, step, references }) });
  const response = await graph({ input, method: "GET", path: id, parameters: { fields: ["id", "account_id", "configured_status", ...Object.keys(expected)].join(",") } }, optional);
  if (!response.ok) return incompleteReadback;
  const row = rowSchema.safeParse(response.value);
  if (!row.success || row.data.id !== id || row.data.account_id !== input.accountId) return incompleteReadback;
  if (!Object.entries(expected).every(([key, value]) => isDeepStrictEqual(row.data[key as keyof typeof row.data], value))) return incompleteReadback;
  return { ok: true, value: row.data };
}

/** Parse the complete snapshot before checkpoint/credentials; the server dispatch owns authority. O(b), <=64KiB. */
function checkInput(required: { input: CampaignDeploymentRequired }): Outcome<Checked> {
  const input = required.input;
  const bounded = boundedJson({ input: { context: input.context, operationId: input.operationId, connectionId: input.connectionId, accountId: input.accountId, plan: input.plan }, maxBytes: 65536 });
  if (!bounded.ok) return bounded;
  const parsed = parse({ schema: inputSchema, input: bounded.value });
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
function creationBody(required: { input: Checked; step: keyof References; references: References }): Record<string, unknown> {
  const { input, step, references } = required;
  if (step === "campaign") return { name: input.plan.campaign.name, objective: input.plan.campaign.objective, special_ad_categories: input.plan.campaign.specialAdCategories, is_adset_budget_sharing_enabled: false, status: "PAUSED" };
  if (step === "creative" && "assetId" in input.plan.ad) return creativeBody({ input, ad: input.plan.ad, references });
  if (step === "ad") return { name: input.plan.ad.name, adset_id: references.adset, creative: { creative_id: "creativeId" in input.plan.ad ? input.plan.ad.creativeId : references.creative }, status: "PAUSED" };
  return adsetBody({ input, references });
}
function creativeBody(required: { input: Checked; ad: Extract<Checked["plan"]["ad"], { assetId: unknown }>; references: References }): Record<string, unknown> {
  const { input, ad, references } = required;
  return { name: input.plan.campaign.name + " creative", object_story_spec: { page_id: ad.pageId, instagram_user_id: ad.instagramUserId,
    link_data: { call_to_action: { type: ad.callToAction, value: { link: ad.link } }, image_hash: references.image, link: ad.link, message: ad.message, ...(ad.headline ? { name: ad.headline } : {}), ...(ad.description ? { description: ad.description } : {}) } } };
}
function adsetBody(required: { input: Checked; references: References }): Record<string, unknown> {
  const command = required.input.plan.adset;
  const { age_min, age_max, ...geo_locations } = command.targeting;
  return { name: command.name, campaign_id: required.references.campaign, status: "PAUSED", bid_strategy: "LOWEST_COST_WITHOUT_CAP", billing_event: command.billingEvent, optimization_goal: command.optimizationGoal,
    ...(command.promotedObject ? { promoted_object: command.promotedObject } : {}), daily_budget: String(command.dailyBudgetMinor), start_time: new Date(command.schedule.start).toISOString(), end_time: new Date(command.schedule.end).toISOString(),
    targeting: { geo_locations, age_min, age_max, ...(command.targeting.zips ? {} : { targeting_automation: { advantage_audience: 0 } }) } };
}
/** Redact thrown journal faults; an append failure always stops creation. O(1) I/O. */
async function checkpoint(required: { input: Checked & Pick<CampaignDeploymentRequired, "checkpoint">; step: string; phase: "dispatch" | "acknowledged"; references: References }): Promise<boolean> {
  const { input, step, phase, references } = required;
  const marker = adsetDispatchSchema.safeParse({ adsetName: input.plan.adset.name });
  const record = step === "adset" && phase === "dispatch" && marker.success ? { record: marker.data } : {};
  try { return (await input.checkpoint({ step, phase, references: { ...references }, ...record })).ok; }
  catch { return false; }
}
/** Normalize vendor read fields without accepting absent schedule or creative evidence. O(1). */
function observedFields(required: { body: Record<string, unknown> }): Record<string, unknown> {
  const { status: _status, bid_strategy: _bidStrategy, is_adset_budget_sharing_enabled: _sharing, ...expected } = required.body;
  if (expected.targeting) { const { targeting_automation: _automation, ...targeting } = expected.targeting as Record<string, unknown>; expected.targeting = targeting; }
  if (expected.start_time) expected.start_time = Date.parse(String(expected.start_time));
  if (expected.end_time) expected.end_time = Date.parse(String(expected.end_time));
  if (expected.creative) expected.creative = { id: (expected.creative as { creative_id: string }).creative_id };
  return expected;
}
function form(required: { body: Record<string, unknown> }): Record<string, string> { return Object.fromEntries(Object.entries(required.body).map(([key, value]) => [key, typeof value === "string" ? value : JSON.stringify(value)])); }
/** Host dispatch owns per-fetch final authority and audit. Exceptions never erase saved IDs. O(b). */
async function graph(required: { input: Checked; method: "GET" | "POST"; path: string; parameters: Record<string, string> }, optional?: CallOptions): Promise<Outcome<unknown>> {
  const { input } = required;
  if (optional?.signal?.aborted) return failure({ code: "cancelled", message: "Meta deployment cancelled" });
  try { return await input.dependencies.dispatch({ context: input.context, operationId: input.operationId, connectionId: input.connectionId, timeoutMs: 15000,
    effect: { operationId: input.operationId, connectionId: input.connectionId, accountId: input.accountId, effects: [required.method === "GET" ? "read" : "write"], argumentsDigest: digest({ value: { plan: input.plan, operationId: input.operationId, apiVersion: adsGraphVersion } }), moneyExposure: null, requiredLimit: null },
    request: { method: required.method, endpoint: `https://graph.facebook.com/${adsGraphVersion}/` + required.path, parameters: required.parameters } }, optional); }
  catch { return failure({ code: "unavailable", message: "Meta deployment outcome unknown" }); }
}
/** Build paused-state evidence while retaining all known IDs on uncertainty. O(1), three IDs maximum. */
function receipt(required: { references: References; hierarchy?: unknown[]; status?: MetaDeploymentResult["status"]; error?: import("@open-marketing/contracts").AppError; step?: string }): Outcome<MetaDeploymentResult> {
  let rejection: Record<string, unknown> = {};
  try { const parsed = z.object({ vendorError: z.object({ httpStatus: z.number(), code: z.number().optional(), subcode: z.number().optional(), message: z.string().max(300) }) }).safeParse(JSON.parse(required.error?.message ?? "null")); if (parsed.success) rejection = { creation: "not_created", failedStep: required.step, vendorError: { ...parsed.data.vendorError, message: receiptFix({ subcode: parsed.data.vendorError.subcode, fallback: parsed.data.vendorError.message }) } }; } catch { /* Non-Graph failures remain unknown. */ }
  return { ok: true, value: { state: "paused", status: required.status ?? "unknown", ...rejection, references: { ...required.references }, entityIds: [required.references.campaign, required.references.adset, required.references.ad].filter((id): id is string => id !== undefined), hierarchy: required.hierarchy ?? [] } };
}

/** Shared plain fixes for the two observed setup failures; preserve other bounded transport errors. */
function receiptFix(required: { subcode?: number; fallback: string }): string {
  if (required.subcode === 1359188) return paymentFix;
  if (required.subcode === 1885183) return appLiveFix;
  return required.fallback;
}
