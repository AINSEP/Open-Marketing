import { z } from "zod";
import { callContextSchema, campaignKeySchema, epochSchema, idSchema, manualLeadProfileSchema, pageQuerySchema, parseBoundary, principalSchema, scopeSchema, timeWindowSchema } from "@open-marketing/contracts";
import type { AppError, CallContext, CallOptions, Outcome } from "@open-marketing/contracts";

const opaqueId = idSchema.regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
export const leadTagSchema = z.string().trim().min(1).max(64).regex(/^[^\p{C}]+$/u);
export const leadTagsSchema = z.array(leadTagSchema).min(1).max(32);
export const leadStageSchema = z.enum(["new", "qualified", "won", "disqualified", "spam"]);
export const leadSourceSchema = z.strictObject({ kind: z.enum(["form", "call", "booking", "manual"]), ref: opaqueId });
export const leadAttributionSchema = z.strictObject({ campaign: campaignKeySchema.nullable(), adId: opaqueId.optional(), touchId: opaqueId.nullable(), touchedAt: epochSchema.nullable(), modelVersion: z.literal("last_paid_touch_30d.v1") })
  .refine(value => value.campaign === null ? value.adId === undefined && value.touchId === null && value.touchedAt === null : value.touchId !== null && value.touchedAt !== null);
export const leadSchema = z.strictObject({ scope: scopeSchema, leadId: opaqueId, subjectId: opaqueId.nullable(), source: leadSourceSchema, occurredAt: epochSchema, createdAt: epochSchema, attribution: leadAttributionSchema, stage: leadStageSchema, revision: epochSchema.min(1), lastEventId: opaqueId, erased: z.boolean(), manual: manualLeadProfileSchema.optional(), tags: leadTagsSchema.optional() })
  .refine(value => value.erased === (value.subjectId === null))
  .refine(value => !value.tags || !value.erased)
  .refine(value => !value.manual || (!value.erased && value.source.kind !== "form"))
  .refine(value => validAttribution({ attribution: value.attribution, occurredAt: value.occurredAt }));
/** Stage writes can report whether a conversion was recorded for delivery. */
export const leadStageResultSchema = leadSchema.safeExtend({ conversionSharing: z.enum(["queued", "not_shared"]).optional() });
/** ID-only append evidence; no addresses, notes, form answers or provider payloads. */
export const leadStageEventSchema = z.strictObject({ scope: scopeSchema, eventId: opaqueId, leadId: opaqueId, revision: epochSchema.min(1), from: leadStageSchema.nullable(), to: leadStageSchema, retractsEventId: opaqueId.nullable(), at: epochSchema, actor: principalSchema, correlationId: idSchema, traceId: idSchema, runId: idSchema.optional() });
export type LeadStage = z.infer<typeof leadStageSchema>;
export type LeadSource = z.infer<typeof leadSourceSchema>;
export type LeadAttribution = z.infer<typeof leadAttributionSchema>;
export type Lead = z.infer<typeof leadSchema>;
export type LeadStageResult = z.infer<typeof leadStageResultSchema>;
export type LeadStageEvent = z.infer<typeof leadStageEventSchema>;
export const captureSchema = z.strictObject({ context: callContextSchema, subjectId: opaqueId, source: leadSourceSchema, occurredAt: epochSchema, attribution: leadAttributionSchema, manual: manualLeadProfileSchema.optional() });
export const stageSchema = z.strictObject({ context: callContextSchema, leadId: opaqueId.describe("Lead ID from the inbox."), to: leadStageSchema.describe("Stage to move the lead to."), expectedRevision: epochSchema.min(1).max(Number.MAX_SAFE_INTEGER - 1).describe("Current revision returned by the lead lookup."), changeId: opaqueId.describe("Stable ID for this stage change.") });
export const getSchema = z.strictObject({ context: callContextSchema, leadId: opaqueId.describe("Lead ID from the inbox or a lead creation result.") });
export const renameSchema = getSchema.extend({ name: manualLeadProfileSchema.shape.name.describe("The person's corrected name.") });
export const inboxPageSchema = pageQuerySchema.safeExtend({ cursor: opaqueId.optional().describe("Cursor from the previous inbox page.") });
export const listSchema = z.strictObject({ context: callContextSchema, query: z.strictObject({
  stage: leadStageSchema.optional().describe("Only leads in this stage."), page: inboxPageSchema.describe("Pagination for the filtered results."), tag: leadTagSchema.optional().describe("Only leads with this tag."), leadId: opaqueId.optional().describe("Only the lead with this exact ID."),
  source: manualLeadProfileSchema.shape.source.optional().describe("Filter by the saved manual Source label."), campaign: campaignKeySchema.optional().describe("Filter by verified campaign attribution."),
  adId: opaqueId.optional().describe("Exact observed ad ID. Supply the owning campaign as well."),
  createdAt: timeWindowSchema.optional().describe("Filter by lead creation time."),
  /** Case-insensitive text match on the manual name or Source. */
  query: z.string().trim().min(1).max(100).optional().describe("Case-insensitive text match on manual lead name or Source."), subjectId: opaqueId.optional().describe("Only leads for this contact subject ID."),
}).refine(query => !query.adId || !!query.campaign).describe("Filters and pagination for the lead inbox.") });
export const changeTagSchema = z.strictObject({ context: callContextSchema, changeId: opaqueId.describe("Stable ID for this tag change."), tag: leadTagSchema.describe("Exact inbox tag to add or remove."),
  leadIds: z.array(opaqueId).min(1).max(100).refine(ids => new Set(ids).size === ids.length).describe("Unique IDs of selected leads."), present: z.boolean() });
export const undoTagSchema = z.strictObject({ context: callContextSchema, changeId: opaqueId, undoes: opaqueId });
export const historySchema = getSchema.extend({ page: pageQuerySchema.safeExtend({ cursor: z.string().max(16).regex(/^[1-9][0-9]*$/).refine(value => Number.isSafeInteger(Number(value))).optional().describe("Cursor from the prior lead history page.") }).describe("Pagination for the stage history.") });
export const purgeSchema = z.strictObject({ context: callContextSchema, subjectId: opaqueId });
/** Half-open creation-time cohort for one attributed plugin/account; 32 days covers 31 local days across DST. */
export const cohortSchema = z.strictObject({ context: callContextSchema, adId: opaqueId.optional(), pluginId: campaignKeySchema.shape.pluginId, accountId: campaignKeySchema.shape.accountId,
  createdAt: z.strictObject({ start: epochSchema, end: epochSchema }).refine(range => range.end > range.start && range.end - range.start <= 32 * 86400000) });
/** Aggregate counts only: <=5,000 campaign groups plus the workspace-wide unattributed bucket. */
export const leadCohortCountsSchema = z.strictObject({ counts: z.array(z.strictObject({ vendorCampaignId: campaignKeySchema.shape.vendorCampaignId, count: epochSchema })).max(5000), unattributed: epochSchema });
export type LeadCohortInput = z.infer<typeof cohortSchema>;
export type LeadCohortCounts = z.infer<typeof leadCohortCountsSchema>;
export const repoCaptureSchema = z.strictObject({ context: callContextSchema, lead: leadSchema, event: leadStageEventSchema }).refine(({ lead }) => lead.tags === undefined);
export const appendSchema = z.strictObject({ context: callContextSchema, leadId: opaqueId, expectedRevision: stageSchema.shape.expectedRevision, event: leadStageEventSchema })
  .refine(value => value.leadId === value.event.leadId && value.event.revision === value.expectedRevision + 1);

/** Redacted domain/storage failures; no input or driver text escapes. */
export function failure(required: { code: AppError["code"] }): Extract<Outcome<never>, { ok: false }> {
  return { ok: false, error: { code: required.code, message: "Leads operation " + required.code, retryable: false } };
}
/** Parse and snapshot before effects; trusted server contexts establish authority.
 * Returns invalid_input/forbidden/cancelled. O(b) for bounded input bytes, no I/O. */
export function parseInput<T extends { context: CallContext }>(required: { schema: z.ZodType<T>; input: unknown }, optional?: CallOptions): Outcome<T> {
  if (optional?.signal?.aborted) return failure({ code: "cancelled" });
  const parsed = parseBoundary(required);
  if (!parsed.ok) return parsed;
  const { principal, scope } = parsed.value.context;
  if (principal.kind === "owner" && principal.ownerId !== scope.ownerId) return failure({ code: "forbidden" });
  return parsed;
}
/** Recheck the inclusive evidence window; server composition owns campaign admission.
 * O(1), pure; false means freeze as unattributed rather than lose the enquiry. */
export function validAttribution(required: { attribution: LeadAttribution; occurredAt: number }): boolean {
  const at = required.attribution.touchedAt;
  return at === null || (at <= required.occurredAt && at >= required.occurredAt - 30 * 86400000);
}
/** Match scoped actor and trace evidence, excluding server-generated event time/ID.
 * O(1), pure; adapters reject caller-forged evidence before writing. */
function eventContextMatches(required: { context: CallContext; event: LeadStageEvent }): boolean {
  const { context, event } = required;
  return JSON.stringify(event.scope) === JSON.stringify(context.scope) && JSON.stringify(event.actor) === JSON.stringify(context.principal)
    && event.correlationId === context.correlationId && event.traceId === context.traceId && event.runId === context.runId;
}
/** Initial projection and ledger must describe the same capture. O(1), no effects. */
export function checkCapture(required: { input: z.infer<typeof repoCaptureSchema>; existing: Lead | null }): Outcome<Lead> {
  const { lead, event, context } = required.input;
  if (!eventContextMatches({ context, event }) || JSON.stringify(lead.scope) !== JSON.stringify(context.scope)) return failure({ code: "forbidden" });
  const initial = lead.stage === "new" && lead.revision === 1 && !lead.erased && event.revision === 1 && event.from === null && event.to === "new" && event.retractsEventId === null;
  if (!initial || event.leadId !== lead.leadId || event.eventId !== lead.lastEventId || event.at !== lead.createdAt) return failure({ code: "invalid_input" });
  const existing = required.existing;
  if (!existing) return { ok: true, value: lead };
  if (existing.erased) return failure({ code: "forbidden" });
  if (existing.subjectId !== lead.subjectId || !sameCapture({ existing, lead })) return failure({ code: "conflict" });
  return { ok: true, value: existing };
}
/** Manual capture retries preserve the first capture time and require an unchanged profile. */
function sameCapture(required: { existing: Lead; lead: Lead }): boolean {
  if (required.lead.manual) return JSON.stringify(required.existing.manual) === JSON.stringify(required.lead.manual);
  return !required.existing.manual && required.existing.occurredAt === required.lead.occurredAt;
}
/** Only a present, hand-entered lead has a stored name. Source, consent and revision are carried over. */
export function checkRename(required: { current: Lead | null; name: string }): Outcome<Lead> {
  const { current, name } = required;
  if (!current || current.erased) return failure({ code: "unavailable" });
  if (!current.manual) return failure({ code: "invalid_input" });
  return { ok: true, value: { ...current, manual: { ...current.manual, name } } };
}
/** CAS and stable change IDs protect retries; replay never reapplies an old stage.
 * O(1), pure; returns the current projection or the next projection, or typed failure. */
export function checkAppend(required: { input: z.infer<typeof appendSchema>; current: Lead | null; previous: LeadStageEvent | null }): Outcome<Lead> {
  const { input, current, previous } = required;
  if (!eventContextMatches({ context: input.context, event: input.event })) return failure({ code: "forbidden" });
  if (!current) return failure({ code: "unavailable" });
  if (current.erased) return failure({ code: "forbidden" });
  if (previous) return checkStageReplay({ input, current, previous });
  if (current.revision !== input.expectedRevision) return failure({ code: "conflict" });
  const event = input.event;
  const retracts = event.to === "spam" ? current.lastEventId : null;
  if (event.from !== current.stage || event.retractsEventId !== retracts) return failure({ code: "invalid_input" });
  return { ok: true, value: { ...current, stage: event.to, revision: event.revision, lastEventId: event.eventId } };
}
/** Replay identity excludes fresh time/trace metadata, retaining original actor and intent. */
function checkStageReplay(required: { input: z.infer<typeof appendSchema>; current: Lead; previous: LeadStageEvent }): Outcome<Lead> {
  const { input, previous } = required;
  if (previous.leadId !== input.leadId || previous.revision !== input.expectedRevision + 1 || previous.to !== input.event.to || JSON.stringify(previous.actor) !== JSON.stringify(input.context.principal)) return failure({ code: "conflict" });
  return { ok: true, value: required.current };
}
