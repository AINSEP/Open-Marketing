import { declaredLeadConsentSchema } from "../api/manual-lead.js";
import { z } from "zod";
import { isLoopbackHostname } from "@jini-ai/core/net";
import { campaignKeySchema, digestSchema, epochSchema, idSchema, moneySchema, parseBoundary, scopeSchema, timeWindowSchema } from "../values/index.js";
import type { CallContext, CallOptions, ClockPort, ObserverPort, Outcome, ServiceContext } from "../values/index.js";
import { metricBatchSchema, metricDaysSchema, metricGrainSchema, metricValuesSchema } from "../metrics/index.js";
export const effectCategorySchema = z.enum(["read", "write", "destructive", "ad_spend", "generation", "halt_stop", "conversion", "post", "publish", "send"]);
export type EffectCategory = z.infer<typeof effectCategorySchema>;
export const moneyExposureSchema = z.strictObject({ amount: moneySchema.describe("Total exposure for the reviewed window."), window: timeWindowSchema.describe("Time window covered by the exposure."), dailyCeiling: moneySchema.optional().describe("Maximum exposure on any one day, when supplied."),
  lifetimeBudget: z.literal(true).optional().describe("Set when the reviewed budget is one total that may be spent on any day.") })
  .refine(value => !value.dailyCeiling || (value.dailyCeiling.minorUnits > 0 && value.dailyCeiling.currency === value.amount.currency));
export type MoneyExposure = z.infer<typeof moneyExposureSchema>;
export const dailyLimitRequirementSchema = z.strictObject({ amount: moneySchema.describe("Required daily limit amount."), timezone: idSchema.describe("Provider account time zone for this limit."), semantics: z.enum(["hard_limit", "average_budget", "maximum_billed"]).describe("How the provider interprets or enforces this limit."), evidenceId: idSchema.describe("Verified evidence identifier for this limit.") });
export type DailyLimitRequirement = z.infer<typeof dailyLimitRequirementSchema>;
export const effectEnvelopeSchema = z.strictObject({ operationId: idSchema, connectionId: idSchema, accountId: idSchema.nullable(), effects: z.array(effectCategorySchema).min(1).max(10), argumentsDigest: digestSchema, moneyExposure: moneyExposureSchema.nullable(), requiredLimit: dailyLimitRequirementSchema.nullable() });
export type EffectEnvelope = z.infer<typeof effectEnvelopeSchema>;
export const capabilityEnvelopeSchema = z.object({ capabilityId: idSchema, version: z.literal(1), pluginId: idSchema, pluginDigest: digestSchema, schemaFingerprint: digestSchema, admitted: z.boolean(), effects: z.array(effectCategorySchema).max(10) });
export type CapabilityEnvelope = z.infer<typeof capabilityEnvelopeSchema>;
export const generationCostQuoteSchema = z.strictObject({ quoteId: idSchema, pluginId: idSchema, pluginDigest: digestSchema, modelConfigurationDigest: digestSchema, argumentsDigest: digestSchema, estimated: moneySchema.nullable(), upperBound: moneySchema.nullable(), pricingEvidenceId: idSchema, expiresAt: epochSchema, status: z.enum(["known", "unknown", "expired"]) });
export type GenerationCostQuote = z.infer<typeof generationCostQuoteSchema>;
export const generationAllowanceSettingsSchema = z.strictObject({ amount: moneySchema.describe("Daily creative generation allowance in USD."), dayTimezone: idSchema.describe("Time zone for the daily generation allowance."), revision: epochSchema.describe("Current revision from the generation allowance settings.") });
export type GenerationAllowanceSettings = z.infer<typeof generationAllowanceSettingsSchema>;
export const paidSendingAllowanceSchema = z.strictObject({ dailyLimit: moneySchema.describe("Daily paid sending allowance in USD."), timezone: z.string().min(1).max(100).describe("Time zone used for the daily message allowance."), revision: epochSchema.describe("Current revision from the paid sending settings.") });
export type PaidSendingAllowance = z.infer<typeof paidSendingAllowanceSchema>;
export const DEFAULT_GENERATION_ALLOWANCE: GenerationAllowanceSettings = Object.freeze({ amount: Object.freeze({ minorUnits: 1000, currency: "USD" }), dayTimezone: "UTC", revision: 0 });
export const generationApprovalRequirementSchema = z.strictObject({ kind: z.enum(["normal_write", "exact_spend", "denied"]), reason: idSchema, quoteId: idSchema, allowanceRevision: epochSchema, dispatchDay: idSchema });
export type GenerationApprovalRequirement = z.infer<typeof generationApprovalRequirementSchema>;
/** Closed stop-only input: extra fields/budget/activation are rejected by the schema. */
export const haltStopRequestSchema = z.strictObject({ operationId: idSchema, scope: scopeSchema, connectionId: idSchema, adAccountId: idSchema, entityIds: z.array(idSchema).min(1).max(100), action: z.enum(["pause", "stop"]), haltId: idSchema, haltEpoch: epochSchema, pluginDigest: digestSchema, bindingId: idSchema, argumentsDigest: digestSchema });
export type HaltStopRequest = z.infer<typeof haltStopRequestSchema>;
export interface HaltStopPermit { readonly kind: "halt-stop"; readonly request: HaltStopRequest; readonly expiresAt: number }
export const measurementGrantSchema = z.strictObject({ kind: z.literal("measurement"), grantId: idSchema.describe('Stable identifier for this permission.'), scope: scopeSchema, connectionId: idSchema.describe('Connection allowed to receive conversion events.'), accountId: idSchema.describe('Account bound to this permission.'), definitionIds: z.array(idSchema).min(1).max(16).describe('Specific allowed conversion definitions.'), destination: idSchema.describe('Destination named by the consent and grant.'), purpose: idSchema.describe('Approved purpose for conversion sharing.'), payloadSchema: idSchema, payloadVersion: z.literal(1), expiresAt: epochSchema.describe('Permission expiry in Unix epoch milliseconds.'), revoked: z.boolean() });
export type MeasurementGrant = z.infer<typeof measurementGrantSchema>;

export const reportMetricsInputSchema = z.strictObject({ grain: metricGrainSchema, days: metricDaysSchema });
export type ReportMetricsInput = z.infer<typeof reportMetricsInputSchema>;
export const campaignStatusInputSchema = z.strictObject({
  vendorCampaignIds: z.array(idSchema).min(1).max(100).refine(values => new Set(values).size === values.length),
});
export const campaignStatusOutputSchema = z.strictObject({
  observedAt: epochSchema, complete: z.boolean(),
  campaigns: z.array(z.strictObject({
    vendorCampaignId: idSchema, status: z.enum(["active", "paused", "ended", "pending", "disapproved", "unknown"]),
    disapprovalDescriptions: z.array(z.string().min(1).max(1000)).max(20),
    /** Count of child ads observed as rejected; absent = not checked/unknown.
     * Reasons stay in disapprovalDescriptions; never changes status. */
    rejectedChildAds: z.number().int().nonnegative().optional(),
    /** Current, campaign-attributable budget as of observedAt; shared/unallocatable budgets are omitted.
     * Omit unknown budgets; this is not historical allocation and never authorizes month-to-date pacing alone. */
    currentBudget: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("daily"), amountMicros: metricValuesSchema.shape.spend.unwrap().unwrap(), currency: moneySchema.shape.currency }),
      z.strictObject({ kind: z.literal("lifetime"), amountMicros: metricValuesSchema.shape.spend.unwrap().unwrap(), currency: moneySchema.shape.currency, flight: timeWindowSchema }),
    ]).optional(),
  })).max(100).refine(values => new Set(values.map(value => value.vendorCampaignId)).size === values.length),
});
export type CampaignStatusOutput = z.infer<typeof campaignStatusOutputSchema>;
export const trackingDestinationUrlSchema = z.url().max(3200).refine(value => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return !url.username && !url.password && (url.protocol === "https:" ||
    (url.protocol === "http:" && isLoopbackHostname({ hostname: url.hostname })));
});
export const trackingTagInputSchema = z.strictObject({ campaignKey: campaignKeySchema, destinationUrl: trackingDestinationUrlSchema.max(2048) });
export type TrackingTagInput = z.infer<typeof trackingTagInputSchema>;
/** Inert text only; parsing does not execute or authorize installation of a snippet. */
export const trackingTagOutputSchema = z.strictObject({ snippet: z.string().max(32768), campaignUrlTemplate: z.string().min(1).max(4096) });
export type TrackingTagOutput = z.infer<typeof trackingTagOutputSchema>;
/** Vendor dry run of one exact deployment plan; the plugin owns the plan schema. */
export const campaignValidateInputSchema = z.strictObject({ operationId: idSchema, plan: z.record(z.string(), z.unknown()) });
/** Vendor rejection/uncertainty is a failed Outcome, never a status. */
const campaignLevelSchema = z.enum(["campaign", "adset", "creative", "ad"]);
/** A vendor may check only some levels; `unsupported` means nothing could be checked. */
export const campaignValidateOutputSchema = z.strictObject({ status: z.enum(["validated", "unsupported"]),
  validated: z.array(campaignLevelSchema).max(4).optional(), notValidated: z.array(campaignLevelSchema).max(4).optional() });
export type CampaignValidateOutput = z.infer<typeof campaignValidateOutputSchema>;
/** Card evidence; argumentsDigest equals the constituent envelope.argumentsDigest that dispatch rechecks. */
export const campaignValidationEvidenceSchema = z.strictObject({ pluginDigest: digestSchema, schemaFingerprint: digestSchema,
  argumentsDigest: digestSchema, status: z.enum(["validated", "unsupported"]), evidenceDigest: digestSchema });
export type CampaignValidationEvidence = z.infer<typeof campaignValidationEvidenceSchema>;
const vendorText = z.string().min(1).max(500);
export const leadFormsListOutputSchema = z.strictObject({
  forms: z.array(z.strictObject({ formId: idSchema, formName: vendorText, pageId: idSchema, pageName: vendorText, status: vendorText.optional() })).max(2500),
  complete: z.boolean(),
});
export const leadSubmissionsInputSchema = z.strictObject({ formId: idSchema.describe('Lead form ID from the form list.'),
  after: z.string().min(1).max(2048).optional().describe('nextCursor from the previous page.') });
export const leadSubmissionsOutputSchema = z.strictObject({
  submissions: z.array(z.strictObject({ submissionId: idSchema, submittedAt: epochSchema, consent: declaredLeadConsentSchema,
    name: z.string().max(500).optional(), email: z.string().max(500).optional(), phone: z.string().max(500).optional() })).max(100),
  nextCursor: z.string().min(1).max(2048).optional(),
});
/** Names to pick from in a form, so nobody has to copy a platform ID. One bounded page; hasMore says it was cut short. */
export const adChoicesInputSchema = z.strictObject({ kind: z.enum(['audience', 'campaign']).describe('Which list of the bound ad account to read.') });
export const adChoicesOutputSchema = z.strictObject({
  items: z.array(z.strictObject({ id: idSchema, label: z.string().min(1).max(500) })).max(100),
  hasMore: z.boolean(),
});
/** Setup checks return bounded guidance only. Readiness requires positive evidence for every check. */
export const setupCheckInputSchema = z.strictObject({ pageId: idSchema.optional().describe('Optional page ID when setup requires a selected page.') });
export const setupCheckOutputSchema = z.strictObject({
  checks: z.array(z.strictObject({ id: idSchema, status: z.enum(["pass", "blocked", "unknown"]), fix: z.string().max(500) }))
    .min(1).max(32).refine(checks => new Set(checks.map(check => check.id)).size === checks.length),
});
export const setupCheckTargetsSchema = z.strictObject({
  items: z.array(z.strictObject({ pluginId: idSchema, connectionId: idSchema, accountId: idSchema, label: z.string().min(1).max(500) })).max(100),
  hasMore: z.boolean(), cursor: idSchema.optional(),
});
const summaryInput = z.strictObject({
  window: timeWindowSchema.refine(({ start, end }) => end - start <= 366 * 86400000).describe("Reporting window in epoch milliseconds, at most 366 days."),
  limit: z.number().int().min(1).max(50).optional().describe("Maximum number of detail rows to request."),
});
const summaryMetadata = z.strictObject({
  complete: z.boolean(), truncated: z.boolean().optional(), timezone: metricBatchSchema.shape.timezone, observedAt: epochSchema,
});
const count = z.number().int().nonnegative();
const trafficCounts = z.strictObject({ visitors: count, sessions: count.optional(), conversions: count.optional() });
const trafficRow = trafficCounts.extend({ channel: z.string().min(1).max(80), detail: z.string().min(1).max(200).optional() });
const trafficSummary = summaryMetadata.extend({
  // Distinct visitors can appear in multiple channels, so use the provider's total.
  totals: trafficCounts,
  rows: z.array(trafficRow).max(50)
    .refine(rows => new Set(rows.map(({ channel, detail }) => JSON.stringify([channel, detail]))).size === rows.length)
    .refine(rows => rows.every((row, index) => index === 0 || rows[index - 1]!.visitors >= row.visitors)),
});
const amountMicros = metricValuesSchema.shape.spend.unwrap().unwrap();
const salesAmounts = z.strictObject({
  grossMicros: amountMicros, refundsMicros: amountMicros,
  netMicros: z.string().regex(/^(0|-?[1-9]\d{0,37})$/),
});
const salesRow = salesAmounts.extend({
  currency: moneySchema.shape.currency,
  orders: count, refunds: count.optional(), newCustomers: count.optional(),
}).refine(({ grossMicros, refundsMicros, netMicros }) => BigInt(grossMicros) - BigInt(refundsMicros) === BigInt(netMicros), {
  when: payload => salesAmounts.loose().safeParse(payload.value).success,
});
const salesSummary = summaryMetadata.extend({
  totals: z.array(salesRow).max(20).refine(rows => new Set(rows.map(row => row.currency)).size === rows.length),
});
const resultsSource = { name: z.string().min(1).max(256), connectionId: idSchema, accountId: idSchema };
export const resultsProviderSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...resultsSource, kind: z.literal("traffic.summary.v1"), summary: trafficSummary.nullable() }),
  z.strictObject({ ...resultsSource, kind: z.literal("sales.summary.v1"), summary: salesSummary.nullable() }),
]);
export type ResultsProvider = z.infer<typeof resultsProviderSchema>;

export const capabilityIdSchema = z.enum(["traffic.summary.v1", "sales.summary.v1", "report.metrics.v1", "campaign.status.v1", "tracking.tag.v1", "campaign.validate.v1", "campaign.deploy",
  "campaign.activate-exact.v1", "campaign.cut.v1", "campaign.halt-stop.v1", "campaign.limit-readback.v1", "campaign.activation-evidence.v1", "brand.extract.v1", "organic.publish.v1", "organic.publish-image.v1", "audience.member.add.v1", "lead.forms-list.v1", "lead.submissions-read.v1", "ad.choices.list.v1", "setup.check.v1"]);
export type CapabilityId = z.infer<typeof capabilityIdSchema>;
const readFloor = Object.freeze(["read"] as const);
const organicPostInput = z.strictObject({
  text: z.string().max(10000).refine(value => value.trim().length > 0).describe('Exact text of the organic post.'),
  languageCode: z.string().regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/).optional().describe('Optional language tag for the post.'),
});
const organicPostOutput = z.strictObject({ status: z.enum(["published", "processing", "rejected", "unknown"]),
  postId: idSchema.optional(), url: z.url({ protocol: /^https$/ }).max(2048).optional() });
const configuredStatus = z.enum(["active", "paused", "other"]);
const positiveMinor = moneySchema.shape.minorUnits.positive();
const activationInput = z.strictObject({ campaignId: idSchema,
  entityIds: z.array(idSchema).min(3).max(10).refine(ids => new Set(ids).size === ids.length) })
  .refine(value => value.entityIds.includes(value.campaignId));
const activationEntities = z.array(z.strictObject({ entityId: idSchema, kind: z.enum(["campaign", "adset", "ad"]),
  parentId: idSchema.nullable(), configured: configuredStatus, effective: idSchema })).min(3).max(10)
  .refine(entities => new Set(entities.map(entity => entity.entityId)).size === entities.length);
const activationEvidence = z.strictObject({ accountId: idSchema, campaignId: idSchema, entities: activationEntities,
  configuredBudget: moneySchema.extend({ minorUnits: positiveMinor }), timezone: metricBatchSchema.shape.timezone, coverage: timeWindowSchema.refine(window => window.end <= 8640000000000000),
  dailyCeiling: moneySchema.extend({ minorUnits: positiveMinor }), flightCeiling: moneySchema.extend({ minorUnits: positiveMinor }),
  accountLimit: z.strictObject({ scope: z.literal("account"), semantics: z.literal("resettable_cumulative"),
    cap: moneySchema.extend({ minorUnits: positiveMinor }), room: moneySchema, observedAt: epochSchema }),
  budgetKind: z.literal("lifetime").optional(), materialDigest: digestSchema }).refine(evidence => {
    const { entities, campaignId } = evidence;
    const parents = new Map(entities.map(entity => [entity.entityId, entity.kind]));
    const root = entities.find(entity => entity.entityId === campaignId);
    if (root?.kind !== "campaign" || root.parentId !== null || !entities.some(entity => entity.kind === "ad")) return false;
    return entities.every(entity => entity.kind === "campaign" ? entity.entityId === campaignId
      : entity.kind === "adset" ? entity.parentId === campaignId : parents.get(entity.parentId ?? "") === "adset");
  });
/** Discovery declares effect floors, never admission or authority. Null schemas reserve an ID only. */
export const capabilityCatalog = Object.freeze({
  "traffic.summary.v1": Object.freeze({ requiredEffects: readFloor, input: summaryInput, output: trafficSummary }),
  "sales.summary.v1": Object.freeze({ requiredEffects: readFloor, input: summaryInput, output: salesSummary }),
  "report.metrics.v1": Object.freeze({ requiredEffects: readFloor, input: reportMetricsInputSchema, output: metricBatchSchema }),
  "campaign.status.v1": Object.freeze({ requiredEffects: readFloor, input: campaignStatusInputSchema, output: campaignStatusOutputSchema }),
  "tracking.tag.v1": Object.freeze({ requiredEffects: readFloor, input: trackingTagInputSchema, output: trackingTagOutputSchema }),
  "campaign.validate.v1": Object.freeze({ requiredEffects: readFloor, input: campaignValidateInputSchema, output: campaignValidateOutputSchema }),
  "campaign.deploy": Object.freeze({ requiredEffects: Object.freeze(["write", "ad_spend"] as const), input: null, output: null }),
  "campaign.activate-exact.v1": Object.freeze({ requiredEffects: Object.freeze(["ad_spend"] as const),
    input: activationInput.extend({ operationId: idSchema, maxDailyBudgetMinor: positiveMinor, minimumAccountRoomMinor: positiveMinor, evidenceDigest: digestSchema,
      budgetIncrease: z.strictObject({ entityId: idSchema, dailyBudgetMinor: positiveMinor }).optional() }),
    output: z.strictObject({ status: z.enum(["active", "budget_observed", "unknown"]), dailyBudgetMinor: positiveMinor.optional(),
      entities: z.array(z.strictObject({ entityId: idSchema, configured: configuredStatus, effective: idSchema })).max(10) }) }),
  "campaign.activation-evidence.v1": Object.freeze({ requiredEffects: readFloor, input: activationInput, output: activationEvidence }),
  "campaign.cut.v1": Object.freeze({ requiredEffects: Object.freeze(["write"] as const),
    input: z.discriminatedUnion("action", [
      z.strictObject({ operationId: idSchema, entityId: idSchema, action: z.literal("pause") }),
      z.strictObject({ operationId: idSchema, entityId: idSchema, action: z.literal("lower_daily_budget"), dailyBudgetMinor: positiveMinor }),
    ]),
    output: z.strictObject({ status: z.enum(["observed", "unknown"]), configured: configuredStatus, dailyBudgetMinor: moneySchema.shape.minorUnits.optional() }) }),
  "campaign.halt-stop.v1": Object.freeze({ requiredEffects: Object.freeze(["halt_stop"] as const), input: haltStopRequestSchema,
    output: z.strictObject({ status: z.enum(["acknowledged", "stopped", "unknown"]), entityIds: z.array(idSchema).max(100) }) }),
  "campaign.limit-readback.v1": Object.freeze({ requiredEffects: readFloor, input: z.strictObject({}),
    output: z.strictObject({ evidenceId: digestSchema, amount: moneySchema, semantics: z.literal("hard_limit"), observedAt: epochSchema, window: timeWindowSchema }) }),
  "brand.extract.v1": Object.freeze({ requiredEffects: Object.freeze(["read", "generation"] as const), input: null, output: null }),
  "organic.publish.v1": Object.freeze({ requiredEffects: Object.freeze(["publish"] as const),
    input: organicPostInput, output: organicPostOutput }),
  "organic.publish-image.v1": Object.freeze({ requiredEffects: Object.freeze(["publish"] as const),
    input: organicPostInput.extend({ image: z.strictObject({
      assetId: idSchema.describe('The saved still-image asset ID.'),
      sha256: digestSchema.describe('The image digest from the exact approval.'),
    }).describe('The media asset and digest from the exact approval.') }), output: organicPostOutput }),
  "lead.forms-list.v1": Object.freeze({ requiredEffects: readFloor, input: z.strictObject({}), output: leadFormsListOutputSchema }),
  "lead.submissions-read.v1": Object.freeze({ requiredEffects: readFloor, input: leadSubmissionsInputSchema, output: leadSubmissionsOutputSchema }),
  "setup.check.v1": Object.freeze({ requiredEffects: readFloor, input: setupCheckInputSchema, output: setupCheckOutputSchema }),
  "ad.choices.list.v1": Object.freeze({ requiredEffects: readFloor, input: adChoicesInputSchema, output: adChoicesOutputSchema }),
  "audience.member.add.v1": Object.freeze({ requiredEffects: Object.freeze(["write"] as const),
    input: z.strictObject({ audienceId: idSchema, emailSha256: z.string().regex(/^[a-f0-9]{64}$/) }),
    output: z.strictObject({ audienceId: idSchema, status: z.enum(["accepted", "unknown"]) }) }),
});
type SchemaCapabilityId = { [K in CapabilityId]: (typeof capabilityCatalog)[K]["input"] extends z.ZodType ? K : never }[CapabilityId];
/** Generic read calls exclude evidence restricted to dedicated host workflows. */
export type CallableCapabilityId = Exclude<{
  [K in SchemaCapabilityId]: (typeof capabilityCatalog)[K]["requiredEffects"] extends typeof readFloor ? K : never
}[SchemaCapabilityId], "campaign.limit-readback.v1" | "campaign.activation-evidence.v1">;
export type CapabilityInput<K extends SchemaCapabilityId> = z.infer<(typeof capabilityCatalog)[K]["input"]>;
export type CapabilityOutput<K extends SchemaCapabilityId> = z.infer<(typeof capabilityCatalog)[K]["output"]>;
/** Plugins bind their own dependencies. The server supplies context and account, never authority via discovery. */
export type PluginCapability<K extends SchemaCapabilityId = CallableCapabilityId> = (required: {
  context: CallContext | ServiceContext; connection: { connectionId: string; accountId: string }; input: CapabilityInput<K>;
}, optional?: CallOptions) => Promise<Outcome<CapabilityOutput<K>>>;
/** Exactly what the server passes as `configuration`; plugins parse it with this schema.
 * Account facts (currency, timezone, country) come from the vendor API, connection identity
 * fields (customer IDs, client logins) from the credential, install-level options from `settings`.
 * @example pluginConfigurationSchema.parse({ scope, connectionId: "c1", accountId: "123", pluginDigest, settings: {} })
 */
export const pluginConfigurationSchema = z.strictObject({
  scope: scopeSchema, connectionId: idSchema, accountId: idSchema, pluginDigest: digestSchema,
  settings: z.record(idSchema, z.unknown()),
});
export type PluginConfiguration = z.infer<typeof pluginConfigurationSchema>;
/** Account-discovery (connectionOnly) tools only; account-bound calls use pluginConfigurationSchema. */
export const pluginConnectionConfigurationSchema = pluginConfigurationSchema.extend({ accountId: z.null() });
export type PluginConnectionConfiguration = z.infer<typeof pluginConnectionConfigurationSchema>;
/** Call-scoped host effects. Settings values are tainted until the plugin validates them.
 * Cancellation/deadlines arrive through each handler's CallOptions; no authority is delegated.
 */
export interface PluginCapabilityDependencies<C extends PluginConfiguration | PluginConnectionConfiguration = PluginConfiguration> {
  readonly fetch: typeof fetch;
  /** Exact, verified bytes for a still-image publication only. */
  readonly publicationImage?: { readonly bytes: Uint8Array; readonly contentType: string };
  readonly credentials: { access(required: { connectionId: string; accountId: C["accountId"] }, optional?: CallOptions): Promise<Outcome<{
    accessToken: string; expiresAt?: number; secrets?: Readonly<Record<string, string>>;
    /** Record verified expiry of this pasted credential version. */
    requireReconnect?(required: Record<string, never>): Promise<Outcome<void>>;
  }>> };
  readonly clock: ClockPort;
  readonly observer: ObserverPort;
  readonly wait: (required: { milliseconds: number }, optional?: CallOptions) => Promise<Outcome<void>>;
  /** Call-local outbound pressure feedback; admission and scheduling remain host-owned. */
  readonly pace?: {
    defer(required: { untilMs: number }): void;
    /** Atomically reserve weighted operations for a shared key through the deadline.
     * Keys are opaque, contain no credentials, and may span account bindings. */
    reserveQuota?(required: { key: string; units: number; limit: number; untilMs: number }): boolean;
    /** Hold one guarded request through bounded response decoding and pressure feedback. */
    fetch?<T>(required: { url: Parameters<typeof fetch>[0]; init: RequestInit & { signal: AbortSignal };
      admit?(required: Record<string, never>): Outcome<void>;
      classify(required: { response: Response }): Promise<T> }): Promise<T>;
  };
  readonly configuration: C;
}
/** Only callable catalog IDs may name handlers; reserved IDs have no executable ABI. */
export type PluginCapabilities = Partial<{ [K in SchemaCapabilityId]: PluginCapability<K> }>;
/** An inert bundle exports createCapabilities with this signature; handlers own vendor codecs.
 * @example const createCapabilities: PluginCapabilitiesFactory = required => ({ "campaign.status.v1": handler });
 */
export type PluginCapabilitiesFactory = (required: PluginCapabilityDependencies) => PluginCapabilities;
const effectRequest = z.strictObject({ capabilityId: capabilityIdSchema, declaredEffects: z.array(effectCategorySchema).max(10) });
/** Fresh union with catalog-owned floors; invalid IDs/effects return invalid_input, no effects.
 * @complexity O(e) time/space, at most ten declared effects.
 * @example effectiveCapabilityEffects({ capabilityId: "campaign.deploy", declaredEffects: ["read"] })
 */
export function effectiveCapabilityEffects(required: { capabilityId: CapabilityId; declaredEffects: readonly EffectCategory[] }): Outcome<readonly EffectCategory[]> {
  const parsed = parseBoundary({ schema: effectRequest, input: required });
  if (!parsed.ok) return parsed;
  return { ok: true, value: [...new Set<EffectCategory>([...capabilityCatalog[parsed.value.capabilityId].requiredEffects, ...parsed.value.declaredEffects])] };
}
