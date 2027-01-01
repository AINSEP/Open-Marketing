import { validateCampaignDeployment } from "./campaign-deployment.js";
import { metaCurrencyExponent } from "./reporting.js";
import { z } from "zod";
import { capabilityCatalog, metricBatchSchema } from "@open-marketing/contracts";
import type { CallContext, CallOptions, CampaignStatusOutput, CapabilityInput, CapabilityOutput, ClockPort, Outcome, PluginCapability, PluginCapabilityDependencies, PluginCapabilities, PluginCapabilitiesFactory, TrackingTagInput } from "@open-marketing/contracts";
import { createAdChoiceCapabilities } from "./ad-choices.js";
import { createAudienceCapabilities } from "./audiences.js";
import { createLeadFormCapabilities } from "./lead-forms.js";
import { campaignIdFilter, createCampaignControlCapabilities } from "./campaign-controls.js";
import { boundedJson, digest, failure, parse } from "./boundary.js";
import { vendorIdSchema } from "./commands.js";
import { boundContext } from "./evidence.js";
export { boundContext } from "./evidence.js";
import type { MetaBinding } from "./evidence.js";
import { createTools, type MetaInstagramDispatch } from "./instagram.js";
import { decodeMetrics, insightRowSchema, insightsParameters } from "./metrics.js";
import { adsGraphVersion, createConfiguredDispatch } from "./instagram-fetch.js";

type Dependencies = { binding: Pick<MetaBinding, "scope" | "connectionId" | "accountId">; dispatch: MetaInstagramDispatch; clock: ClockPort };
type Reads = { [K in "report.metrics.v1" | "campaign.status.v1" | "tracking.tag.v1"]: PluginCapability<K> };
const accountSchema = z.object({ id: z.string().regex(/^act_[1-9][0-9]{0,31}$/), account_id: vendorIdSchema, currency: z.string().regex(/^[A-Z]{3}$/), timezone_name: metricBatchSchema.shape.timezone });
const pagingSchema = z.object({ next: z.string().min(1).max(8192).optional(), cursors: z.object({ after: z.string().min(1).max(2048) }).optional() }).optional();
const issue = z.object({ error_message: z.string().min(1).max(1000).optional(), error_summary: z.string().min(1).max(1000).optional() });
const budgetAmountSchema = z.union([z.literal("0"), z.string().regex(/^[1-9][0-9]{0,17}$/)]);
const metaTimeSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:[+-]\d{4}|Z)$/);
const campaignSchema = z.object({ id: vendorIdSchema, account_id: vendorIdSchema, effective_status: z.string().min(1).max(100), issues_info: z.array(issue).max(20).nullish(),
  daily_budget: budgetAmountSchema.optional().catch(undefined), lifetime_budget: budgetAmountSchema.optional().catch(undefined), start_time: metaTimeSchema.optional().catch(undefined), stop_time: metaTimeSchema.optional().catch(undefined),
});
const feedback = z.record(z.string().max(100), z.string().min(1).max(1000));
const adSchema = z.object({ id: vendorIdSchema, account_id: vendorIdSchema, campaign_id: vendorIdSchema, effective_status: z.string().min(1).max(100), ad_review_feedback: z.object({ global: feedback.optional(), placement_specific: z.record(z.string().max(100), feedback).optional() }).nullish() });
const adsetSchema = z.object({ id: vendorIdSchema, account_id: vendorIdSchema, campaign_id: vendorIdSchema, promoted_object: z.object({ pixel_id: vendorIdSchema.optional() }).nullish() });
// Unlike the campaign row, a garbled ad-set budget fails the read: skipping one would shrink the total.
const budgetAdsetSchema = z.object({ id: vendorIdSchema, account_id: vendorIdSchema, campaign_id: vendorIdSchema, effective_status: z.string().min(1).max(100),
  daily_budget: budgetAmountSchema.optional(), lifetime_budget: budgetAmountSchema.optional(), start_time: metaTimeSchema.optional(), end_time: metaTimeSchema.optional(), is_budget_schedule_enabled: z.boolean().optional() });
// Every status an edge can list (Meta does not list deleted objects), so a stopped ad set is seen, not silently left out.
const listedAdsetStatuses = JSON.stringify(["ACTIVE", "PAUSED", "PENDING_REVIEW", "DISAPPROVED", "PREAPPROVED", "PENDING_BILLING_INFO", "CAMPAIGN_PAUSED", "ARCHIVED", "ADSET_PAUSED", "IN_PROCESS", "WITH_ISSUES"]);
// Switched on: these spend whenever the campaign does. Any other status makes the campaign's total unknown.
const switchedOnAdsetStatuses = new Set(["ACTIVE", "CAMPAIGN_PAUSED", "IN_PROCESS", "WITH_ISSUES"]);
type Budget = { kind: "daily" | "lifetime"; minor: bigint; start?: number; end?: number };
const pixelSchema = z.object({ id: vendorIdSchema, code: z.string().max(32768).optional() });
type ReadCall = (required: { edge: string; parameters: Record<string, string> }) => Promise<Outcome<unknown>>;

/** Canonical server ABI using the existing bounded Graph dispatch; no construction-time I/O.
 * Invalid configuration returns typed failures before credentials/fetch; no authority port.
 * @complexity O(1) setup; handlers share the bounded reader's per-invocation limits.
 * @example createCapabilities({ fetch, credentials, clock, observer, wait, configuration })
 */
export const createCapabilities = ((required: PluginCapabilityDependencies): Reads & Record<"campaign.validate.v1", PluginCapability<"campaign.validate.v1">> & PluginCapabilities & ReturnType<typeof createCampaignControlCapabilities> & ReturnType<typeof createLeadFormCapabilities> & ReturnType<typeof createAdChoiceCapabilities> => {
  const configured = createConfiguredDispatch(required);
  const audiences = createAudienceCapabilities({ configured });
  const choices = createAdChoiceCapabilities({ configured });
  const controls = createCampaignControlCapabilities({ configured, clock: required.clock });
  const leadForms = createLeadFormCapabilities({ configured, dependencies: required });
  if (!configured.ok) return {
    "report.metrics.v1": async () => configured,
    "campaign.validate.v1": async () => configured,
    "setup.check.v1": async () => configured,
    "campaign.status.v1": async () => configured,
    "tracking.tag.v1": async () => configured,
    ...audiences,
    ...controls,
    ...leadForms,
    ...choices,
  };
  const { configuration, dispatch } = configured.value;
  const { scope, connectionId, accountId } = configuration;
  const validate: PluginCapability<"campaign.validate.v1"> = (call, options) => validateCampaignDeployment({ dependencies: required, call }, options);
  return { "campaign.validate.v1": validate, "setup.check.v1": bindSetupCheck({ dependencies: required, binding: { scope, connectionId, accountId } }), ...createReadCapabilities({ binding: { scope, connectionId, accountId }, dispatch, clock: required.clock }), ...audiences, ...controls, ...leadForms, ...choices };
}) satisfies PluginCapabilitiesFactory;

/** Use the same doctor and guarded token handling as the existing setup command. */
function bindSetupCheck({ dependencies, binding }: { dependencies: PluginCapabilityDependencies; binding: Dependencies["binding"] }): PluginCapability<"setup.check.v1"> {
  const tools = createTools(dependencies);
  return async (call, options) => {
    const context = boundContext({ binding, call });
    if (!context.ok) return context;
    const input = parse({ schema: capabilityCatalog["setup.check.v1"].input, input: call.input });
    if (!input.ok) return input;
    const result = await tools.invoke({ context: context.value, name: "setup_check", connection: call.connection,
      input: input.value, operationId: context.value.correlationId, moneyExposure: null, requiredLimit: null }, options);
    return result.ok ? parse({ schema: capabilityCatalog["setup.check.v1"].output, input: result.value }) : result;
  };
}

/** Bind only the activation handlers with the billing proof supplied by the eligible host. */
export function createCampaignActivationCapabilities({ dependencies, billingProof }: { dependencies: PluginCapabilityDependencies; billingProof: string }) {
  const configured = createConfiguredDispatch(dependencies);
  const controls = createCampaignControlCapabilities({ configured, clock: dependencies.clock, billingProof });
  return { "campaign.activation-evidence.v1": controls["campaign.activation-evidence.v1"],
    "campaign.activate-exact.v1": controls["campaign.activate-exact.v1"] };
}

/** Bind the three inert read capabilities to server-owned dependencies; discovery grants no authority.
 * @param required - Trusted account binding, guarded dispatch and injected clock.
 * @returns Frozen PluginCapability functions; typed failures, no retries or write operations.
 * @example createReadCapabilities({ binding, dispatch, clock })
 * @complexity O(n) bounded projection; <=27 requests, <=30s, <=27MiB aggregate per invocation.
 */
export function createReadCapabilities(required: Dependencies): Reads {
  return {
    "report.metrics.v1": (input, options) => invokeRead({ dependencies: required, id: "report.metrics.v1", call: input }, options),
    "campaign.status.v1": (input, options) => invokeRead({ dependencies: required, id: "campaign.status.v1", call: input }, options),
    "tracking.tag.v1": (input, options) => invokeRead({ dependencies: required, id: "tracking.tag.v1", call: input }, options),
  };
}
/** One error boundary for a foreign dispatch; validate context, input and ownership before I/O. */
async function invokeRead<K extends keyof Reads>(required: { dependencies: Dependencies; id: K; call: Parameters<PluginCapability<K>>[0] }, optional?: CallOptions): Promise<Outcome<CapabilityOutput<K>>> {
  try {
    const { dependencies, call, id } = required;
    const context = boundContext({ binding: dependencies.binding, call });
    if (!context.ok) return context;
    const input = capabilityCatalog[id].input.safeParse(call.input);
    if (!input.success) return failure({ code: "invalid_input", message: "Invalid Meta read input" });
    // JINI gap: the signal passed to host ports must stay linked to the caller after the read returns.
    const signal = AbortSignal.any([AbortSignal.timeout(30000), ...(optional?.signal ? [optional.signal] : [])]);
    const result = await executeRead({ dependencies, read: boundedReader({ dependencies, context: context.value, id, input: input.data, signal }), input: input.data });
    if (!result.ok) return result;
    const output = capabilityCatalog[id].output.safeParse(result.value);
    if (!output.success) return failure({ code: "invalid_input", message: "Invalid Meta read output" });
    return { ok: true, value: output.data as CapabilityOutput<K> };
  } catch { return failure({ code: "unavailable", message: "Meta read boundary unavailable" }); }
}
function executeRead(required: { dependencies: Dependencies; read: ReadCall; input: CapabilityInput<keyof Reads> }): Promise<Outcome<unknown>> {
  if ("grain" in required.input) return readMetrics({ ...required, input: required.input });
  if ("vendorCampaignIds" in required.input) return readStatus({ ...required, ids: required.input.vendorCampaignIds });
  return readTag({ ...required, input: required.input });
}
/** Fresh per-invocation limits. Never follow paging.next, retain credentials, retry or perform per-item I/O.
 * The dispatch/fetch supplied by the host owns egress audit and trace instrumentation.
 * At most 27 responses of <=1 MiB each bound aggregate bytes to 27 MiB.
 */
function boundedReader(required: { dependencies: Dependencies; context: CallContext; id: keyof Reads; input: unknown; signal: AbortSignal }): ReadCall {
  const { dependencies, context, signal } = required;
  const argumentsDigest = digest({ value: { capabilityId: required.id, input: required.input } });
  let requests = 0;
  return async input => {
    if (signal.aborted) return failure({ code: "cancelled", message: "Meta read cancelled or deadline exceeded" });
    if (requests >= 27) return failure({ code: "limit_exceeded", message: "Meta request limit exceeded" });
    requests += 1;
    const response = await dependencies.dispatch({ context, connectionId: dependencies.binding.connectionId, operationId: context.correlationId,
      effect: { operationId: context.correlationId, connectionId: dependencies.binding.connectionId, accountId: dependencies.binding.accountId, effects: ["read"], argumentsDigest, moneyExposure: null, requiredLimit: null },
      request: { method: "GET", endpoint: `https://graph.facebook.com/${adsGraphVersion}/act_${dependencies.binding.accountId}${input.edge}`, parameters: input.parameters }, timeoutMs: 15000,
    }, { signal });
    if (!response.ok) return response;
    if (signal.aborted) return failure({ code: "cancelled", message: "Meta read deadline exceeded" });
    return boundedJson({ input: response.value, maxBytes: 1048576 });
  };
}
/** Cursor-only pagination on a reconstructed account edge; terminal pages may still contain cursors.
 * @complexity O(n) time/space <=5,000 entities; total requests/bytes/deadline shared by all edges.
 */
async function pages<T>(required: { read: ReadCall; edge: string; parameters: Record<string, string>; schema: z.ZodType<T> }): Promise<Outcome<T[]>> {
  const schema = z.object({ data: z.array(required.schema).max(5001), paging: pagingSchema, error: z.never().optional() });
  const rows: T[] = [];
  const cursors = new Set<string>();
  let after: string | undefined;
  while (true) {
    const page = await readPage({ ...required, schema, after });
    if (!page.ok) return page;
    rows.push(...page.value.data);
    if (rows.length > 5000) return failure({ code: "limit_exceeded", message: "Meta row limit exceeded" });
    if (!page.value.paging?.next) return { ok: true, value: rows };
    after = page.value.paging.cursors?.after;
    if (!after || cursors.has(after)) return failure({ code: "invalid_input", message: "Invalid or repeated Meta cursor" });
    cursors.add(after);
  }
}
async function readPage<T>(required: { read: ReadCall; edge: string; parameters: Record<string, string>; schema: z.ZodType<T>; after?: string }): Promise<Outcome<T>> {
  const response = await required.read({ edge: required.edge, parameters: { ...required.parameters, limit: required.edge === "/insights" ? "200" : "500", ...(required.after ? { after: required.after } : {}) } });
  if (!response.ok) return response;
  return parse({ schema: required.schema, input: response.value });
}
/** Fetch and validate account metadata for metrics and status; one request within the invocation limit.
 * O(1), no caching; transport/parse/foreign-account failures remain typed.
 */
async function readAccount(required: { dependencies: Dependencies; read: ReadCall }): Promise<Outcome<z.infer<typeof accountSchema>>> {
  const account = await required.read({ edge: "", parameters: { fields: "id,account_id,currency,timezone_name" } });
  if (!account.ok) return account;
  const metadata = parse({ schema: accountSchema, input: account.value });
  if (!metadata.ok) return metadata;
  const binding = required.dependencies.binding;
  if (metadata.value.account_id !== binding.accountId || metadata.value.id !== "act_" + binding.accountId) return failure({ code: "forbidden", message: "Foreign Meta account metadata" });
  return metadata;
}
/** Reuse validated account facts before reading daily insights; existing bounds and decoding apply. */
async function readMetrics(required: { dependencies: Dependencies; read: ReadCall; input: Parameters<typeof insightsParameters>[0]["input"] }): Promise<Outcome<unknown>> {
  const metadata = await readAccount(required);
  if (!metadata.ok) return metadata;
  const binding = required.dependencies.binding;
  const rows = await pages({ read: required.read, edge: "/insights", parameters: insightsParameters({ input: required.input }), schema: insightRowSchema });
  if (!rows.ok) return rows;
  return decodeMetrics({ rows: rows.value, ...binding, currency: metadata.value.currency, timezone: metadata.value.timezone_name, input: required.input, retrievedAt: required.dependencies.clock.now({}) });
}
/** Read account facts and complete campaign/ad edges within the existing request/row bounds. */
async function readStatus(required: { dependencies: Dependencies; read: ReadCall; ids: string[] }): Promise<Outcome<unknown>> {
  if (required.ids.some(id => !vendorIdSchema.safeParse(id).success)) return failure({ code: "invalid_input", message: "Invalid Meta campaign ID" });
  const metadata = await readAccount(required);
  if (!metadata.ok) return metadata;
  const parameters = { filtering: campaignIdFilter({ ids: required.ids }), fields: "id,account_id,effective_status,issues_info,daily_budget,lifetime_budget,start_time,stop_time" };
  const campaigns = await pages({ read: required.read, edge: "/campaigns", parameters, schema: campaignSchema });
  if (!campaigns.ok) return campaigns;
  const ads = await pages({ read: required.read, edge: "/ads", parameters: { filtering: parameters.filtering, fields: "id,account_id,campaign_id,effective_status,ad_review_feedback" }, schema: adSchema });
  if (!ads.ok) return ads;
  if (campaigns.value.some(row => row.account_id !== required.dependencies.binding.accountId || !required.ids.includes(row.id))) return failure({ code: "forbidden", message: "Foreign Meta campaign" });
  if (ads.value.some(row => row.account_id !== required.dependencies.binding.accountId || !required.ids.includes(row.campaign_id))) return failure({ code: "forbidden", message: "Foreign Meta ad" });
  if (new Set(campaigns.value.map(row => row.id)).size !== campaigns.value.length || new Set(ads.value.map(row => row.id)).size !== ads.value.length) return failure({ code: "invalid_input", message: "Duplicate Meta status row" });
  const budgets = await adsetBudgets({ ...required, campaigns: campaigns.value });
  if (!budgets.ok) return budgets;
  const evidence = campaignReasons({ ads: ads.value });
  const observations = new Map(campaigns.value.map(row => [row.id, campaignObservation({ campaign: row, budget: hasOwnBudget(row) ? ownBudget(row) : budgets.value.get(row.id), evidence: evidence.get(row.id), currency: metadata.value.currency })]));
  return { ok: true, value: { observedAt: required.dependencies.clock.now({}), complete: observations.size === required.ids.length,
    campaigns: required.ids.map(id => observations.get(id) ?? { vendorCampaignId: id, status: "unknown", disapprovalDescriptions: [] }),
  } };
}
/** Preserve campaign state/reasons while projecting optional budget and checked child evidence. */
function campaignObservation(required: { campaign: z.infer<typeof campaignSchema>; budget?: Budget; evidence?: { descriptions: string[]; rejectedChildAds: number }; currency: string }): unknown {
  const statuses: Record<string, string> = { ACTIVE: "active", PAUSED: "paused", CAMPAIGN_PAUSED: "paused", ARCHIVED: "ended", DELETED: "ended", PENDING_REVIEW: "pending", PREAPPROVED: "pending", DISAPPROVED: "disapproved" };
  const issues = required.campaign.issues_info?.flatMap(value => value.error_message ?? value.error_summary ?? []) ?? [];
  const budget = currentBudget(required);
  return { vendorCampaignId: required.campaign.id, status: statuses[required.campaign.effective_status] ?? "unknown", disapprovalDescriptions: [...new Set([...issues, ...(required.evidence?.descriptions ?? [])])], rejectedChildAds: required.evidence?.rejectedChildAds ?? 0, ...(budget ? { currentBudget: budget } : {}) };
}
function hasOwnBudget(row: { daily_budget?: string; lifetime_budget?: string }): boolean {
  return [row.daily_budget, row.lifetime_budget].some(amount => amount !== undefined && amount !== "0");
}
function metaTime({ value }: { value?: string }): number {
  return Date.parse(value?.replace(/([+-]\d{2})(\d{2})$/, "$1:$2") ?? "");
}
/** Exactly one set amount, else unknown; only a lifetime amount carries a flight. O(1). */
function budgetOf(required: { daily?: string; lifetime?: string; start?: string; end?: string }): Budget | undefined {
  const daily = required.daily === "0" ? undefined : required.daily;
  const lifetime = required.lifetime === "0" ? undefined : required.lifetime;
  if (Boolean(daily) === Boolean(lifetime)) return undefined;
  if (daily) return { kind: "daily", minor: BigInt(daily) };
  return { kind: "lifetime", minor: BigInt(lifetime!), start: metaTime({ value: required.start }), end: metaTime({ value: required.end }) };
}
function ownBudget(row: z.infer<typeof campaignSchema>): Budget | undefined {
  return budgetOf({ daily: row.daily_budget, lifetime: row.lifetime_budget, start: row.start_time, end: row.stop_time });
}
function adsetBudget(row: z.infer<typeof budgetAdsetSchema>): Budget | undefined {
  if (!switchedOnAdsetStatuses.has(row.effective_status) || row.is_budget_schedule_enabled !== false) return undefined;
  return budgetOf({ daily: row.daily_budget, lifetime: row.lifetime_budget, start: row.start_time, end: row.end_time });
}
/** All daily, or all lifetime on one flight; anything else is unknown, never a partial total. O(rows). */
function totalBudget({ rows }: { rows: z.infer<typeof budgetAdsetSchema>[] }): Budget | undefined {
  const budgets = rows.map(adsetBudget);
  const first = budgets[0];
  if (!first) return undefined;
  let minor = 0n;
  for (const budget of budgets) {
    if (!budget || budget.kind !== first.kind || budget.start !== first.start || budget.end !== first.end) return undefined;
    minor += budget.minor;
  }
  return { ...first, minor };
}
/** Ad-set totals for campaigns with no budget of their own, from one bounded edge read. A failed or
 * incomplete read leaves those budgets unknown and keeps the statuses. O(rows), <=5,000 rows. */
async function adsetBudgets(required: { dependencies: Dependencies; read: ReadCall; campaigns: z.infer<typeof campaignSchema>[] }): Promise<Outcome<Map<string, Budget>>> {
  const ids = required.campaigns.filter(row => !hasOwnBudget(row)).map(row => row.id);
  const budgets = new Map<string, Budget>();
  if (!ids.length) return { ok: true, value: budgets };
  const adsets = await pages({ read: required.read, edge: "/adsets", schema: budgetAdsetSchema, parameters: { filtering: campaignIdFilter({ ids }), effective_status: listedAdsetStatuses,
    fields: "id,account_id,campaign_id,effective_status,daily_budget,lifetime_budget,start_time,end_time,is_budget_schedule_enabled" } });
  if (!adsets.ok) return adsets.error.code === "cancelled" ? adsets : { ok: true, value: budgets };
  if (adsets.value.some(row => row.account_id !== required.dependencies.binding.accountId || !ids.includes(row.campaign_id))) return failure({ code: "forbidden", message: "Foreign Meta ad set" });
  if (new Set(adsets.value.map(row => row.id)).size !== adsets.value.length) return failure({ code: "invalid_input", message: "Duplicate Meta status row" });
  for (const id of ids) {
    const total = totalBudget({ rows: adsets.value.filter(row => row.campaign_id === id) });
    if (total) budgets.set(id, total);
  }
  return { ok: true, value: budgets };
}
/** Scale Meta minimum-denomination text exactly; unknown budgets and invalid flights are omitted.
 * O(1) bounded string/schema work; no ISO exponent lookup, floats, I/O or historical inference.
 */
function currentBudget({ budget, currency }: { budget?: Budget; currency: string }): CampaignStatusOutput["campaigns"][number]["currentBudget"] {
  if (!budget) return undefined;
  const amountMicros = budget.minor + "0".repeat(6 - metaCurrencyExponent({ currency }));
  const candidate = budget.kind === "daily" ? { kind: budget.kind, amountMicros, currency } : { kind: budget.kind, amountMicros, currency, flight: { start: budget.start, end: budget.end } };
  const checked = capabilityCatalog["campaign.status.v1"].output.shape.campaigns.element.shape.currentBudget.safeParse(candidate);
  return checked.success ? checked.data : undefined;
}
function reviewReasons({ ad }: { ad: z.infer<typeof adSchema> }): string[] {
  const review = ad.ad_review_feedback;
  return [...Object.values(review?.global ?? {}), ...Object.values(review?.placement_specific ?? {}).flatMap(value => Object.values(value))];
}
/** Count rejected ads and group their existing feedback once. O(a+r), <=5,000 ads, bounded feedback bytes. */
function campaignReasons({ ads }: { ads: z.infer<typeof adSchema>[] }): Map<string, { descriptions: string[]; rejectedChildAds: number }> {
  const evidenceByCampaign = new Map<string, { descriptions: string[]; rejectedChildAds: number }>();
  for (const ad of ads) {
    if (ad.effective_status !== "DISAPPROVED") continue;
    const evidence = evidenceByCampaign.get(ad.campaign_id) ?? { descriptions: [], rejectedChildAds: 0 };
    evidence.descriptions.push(...reviewReasons({ ad }));
    evidence.rejectedChildAds += 1;
    evidenceByCampaign.set(ad.campaign_id, evidence);
  }
  return evidenceByCampaign;
}
async function readTag(required: { dependencies: Dependencies; read: ReadCall; input: TrackingTagInput }): Promise<Outcome<unknown>> {
  const { campaignKey, destinationUrl } = required.input;
  if (campaignKey.pluginId !== "meta-ads" || campaignKey.accountId !== required.dependencies.binding.accountId) return failure({ code: "forbidden", message: "Meta tracking key mismatch" });
  if (!vendorIdSchema.safeParse(campaignKey.vendorCampaignId).success) return failure({ code: "invalid_input", message: "Invalid Meta campaign ID" });
  const adsets = await pages({ read: required.read, edge: "/adsets", parameters: { fields: "id,account_id,campaign_id,promoted_object", filtering: campaignIdFilter({ ids: [campaignKey.vendorCampaignId] }) }, schema: adsetSchema });
  if (!adsets.ok) return adsets;
  if (adsets.value.some(row => row.account_id !== campaignKey.accountId || row.campaign_id !== campaignKey.vendorCampaignId)) return failure({ code: "forbidden", message: "Foreign Meta tracking ad set" });
  const pixelIds = new Set(adsets.value.map(row => row.promoted_object?.pixel_id));
  if (pixelIds.size !== 1 || pixelIds.has(undefined)) return failure({ code: "unavailable", message: "Meta campaign pixel missing or ambiguous" });
  const pixels = await pages({ read: required.read, edge: "/adspixels", parameters: { fields: "id,code" }, schema: pixelSchema });
  if (!pixels.ok) return pixels;
  const matches = pixels.value.filter(row => pixelIds.has(row.id));
  if (matches.length !== 1 || !matches[0].code) return failure({ code: "unavailable", message: "Meta account pixel code unavailable" });
  const url = new URL(destinationUrl);
  url.searchParams.set("utm_source", "meta-ads"); url.searchParams.set("utm_medium", "paid");
  url.searchParams.set("om_a", campaignKey.accountId); url.searchParams.set("utm_id", "{{campaign.id}}");
  url.searchParams.set("om_ad", "{{ad.id}}");
  return { ok: true, value: { snippet: matches[0].code, campaignUrlTemplate: url.toString().replace("utm_id=%7B%7Bcampaign.id%7D%7D", "utm_id={{campaign.id}}").replace("om_ad=%7B%7Bad.id%7D%7D", "om_ad={{ad.id}}") } };
}
