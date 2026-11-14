import { cliFailureSchema, a2uiSurfacePayloadSchema, campaignKeySchema, epochSchema, idSchema, credentialPluginStatusSchema, oauthClientStatusSchema, oauthStatusSchema, oauthChallengeSchema as sharedOAuthChallengeSchema } from '@open-marketing/contracts';
import { z } from "zod";
import { toolRequestedPayloadSchema, toolResultPayloadSchema, approvalPayloadSchema, chatMessageSchema, confirmationCardSchema, navigationActionSchema, navigationTargetSchema, studioNavigationTargetSchema, moneySchema, runEventSchema, parseBoundary } from "@open-marketing/contracts";
import type { Outcome, RunEvent } from "@open-marketing/contracts";
import { displayId, leadDisplaySchema, leadStageRequestSchema, oauthClientSetSchema, pluginOAuthStatusSchema } from "./lead-oauth.js";
import type { LeadDisplay, LeadStageRequest, OAuthClientRequest, OAuthClientStatus, OAuthStatus } from "./lead-oauth.js";
export { leadDisplaySchema, leadStageRequestSchema, oauthClientSetSchema, pluginOAuthStatusSchema };
export type { LeadDisplay, LeadStageRequest, OAuthClientRequest, OAuthClientStatus, OAuthStatus };
import type { StudioPayload, StudioSnapshot } from "./types.js";

const row = z.strictObject({ id: z.string().min(1).max(256), title: z.string().max(200), detail: z.string().max(1024), status: z.string().max(100) });
// Legacy rows remain required; add-on rows are optional and unknown route keys still fail.
const snapshotRows = z.record(z.string(), z.array(row).max(100))
  .refine(rows => Object.keys(rows).every(target => studioNavigationTargetSchema.safeParse(target).success))
  .refine(rows => navigationTargetSchema.options.every(target => target in rows));
const title = z.string().min(1).max(200);
const detail = z.string().max(1024);
const evidenceList = z.array(detail).max(100);
const creativeSchema = z.strictObject({
  generations: z.array(z.strictObject({
    id: displayId, title, brief: detail, status: z.enum(["review", "pending", "succeeded", "failed", "unknown"]),
    quote: moneySchema.nullable(), estimated: moneySchema.nullable(), actual: moneySchema.nullable(), costEvidence: detail,
    allowanceClassification: z.enum(["within_allowance", "over_allowance", "unknown_cost"]), approvalCardId: displayId.nullable(),
  })).max(100),
  assets: z.array(z.strictObject({
    id: displayId, title, dimensions: z.string().max(100), originalId: displayId.nullable(), crop: detail.nullable(),
    provenance: detail, cost: moneySchema.nullable(), costEvidence: detail, importEvidence: detail,
  })).max(100),
});
const campaignsSchema = z.strictObject({
  drafts: z.array(z.strictObject({
    id: displayId, title, status: z.literal("paused"), review: z.enum(["ready", "blocked", "unavailable"]),
    reasons: evidenceList, approvalCardId: displayId.nullable(),
  })).max(100),
  halts: z.array(z.strictObject({
    id: displayId, account: title, localBarrier: z.enum(["blocked", "unconfirmed"]),
    remoteStop: z.enum(["stopped", "pending", "partial", "unknown"]), detail, operationId: displayId, auditId: displayId,
  })).max(100),
  allowances: z.array(z.strictObject({
    id: z.enum(["image-generation", "paid-sending"]), title, daily: moneySchema, used: moneySchema,
    reserved: moneySchema, remaining: moneySchema, timezone: z.string().min(1).max(100), reset: detail, revision: detail,
  })).max(100),
});
const operationsSchema = z.strictObject({
  reports: z.array(z.strictObject({
    id: displayId, title, source: z.enum(["om_ledger", "platform_report", "om_attribution"]),
    period: title, freshness: detail, gaps: evidenceList, restates: displayId.nullable(),
    cac: moneySchema.nullable(), cacReason: detail.nullable(),
  })).max(100),
  connections: z.array(z.strictObject({
    id: displayId, title, status: z.enum(["connected", "reauthentication_required", "not_connected"]), scope: detail, recovery: detail,
  })).max(100),
  plugins: z.array(z.strictObject({
    id: displayId, title, version: z.string().min(1).max(100), status: z.enum(["admitted", "update_requires_review", "revoked"]), authority: detail, recovery: detail,
  })).max(100),
  measurementGrant: z.strictObject({ status: z.enum(["active", "revoked", "unavailable"]), events: evidenceList, destinations: evidenceList, purposes: evidenceList, detail }),
  activity: z.array(z.strictObject({
    id: displayId, title, status: z.enum(["recorded", "pending", "unknown"]), operationId: displayId,
    jobId: displayId.nullable(), auditId: displayId.nullable(), detail,
  })).max(100),
});
const snapshotSchema = z.strictObject({
  workspace: z.string().max(100), mode: z.enum(["sample", "connected", "unavailable"]),
  metrics: z.array(z.strictObject({ label: z.string().max(100), value: z.string().max(100), detail: z.string().max(200) })).max(12),
  rows: snapshotRows, messages: z.array(chatMessageSchema).max(200), cards: z.array(confirmationCardSchema).max(50),
  allowance: z.strictObject({ daily: moneySchema, remaining: moneySchema, timezone: z.string().max(100) }),
  pages: z.strictObject({ creative: creativeSchema, campaigns: campaignsSchema, operations: operationsSchema }).optional(),
});
const payloadSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("message"), message: chatMessageSchema }),
  z.strictObject({ type: z.literal("navigation"), action: navigationActionSchema }),
  z.strictObject({ type: z.literal("status"), text: z.string().max(1024) }),
  z.strictObject({ type: z.literal("text_delta"), text: z.string().max(65536) }),
  toolRequestedPayloadSchema, toolResultPayloadSchema, approvalPayloadSchema, a2uiSurfacePayloadSchema,
]);
const secretKey = /^(authorization|password|secret|client[_-]?secret|access[_-]?token|refresh[_-]?token|api[_-]?key|bearer|credentials?)$/i;
const secretText = /\bBearer\s+\S+|\bsk-[a-zA-Z0-9_-]{12,}|-----BEGIN .*PRIVATE KEY-----/;

/** Reject sensitive payloads intact: redacting exact arguments changes what was reviewed.
 * Server redaction remains the primary secret boundary.
 * @complexity O(characters), at most 262144 serialized characters and 16 object levels.
 */
export function isSafeUiValue(required: { value: unknown; maxCharacters: number }): boolean {
  try {
    const serialized = JSON.stringify(required.value);
    if (!serialized || serialized.length > required.maxCharacters) return false;
    return inspectValue({ value: required.value, depth: 0 });
  } catch { return false; }
}
function inspectValue(required: { value: unknown; depth: number }): boolean {
  if (required.depth > 16) return false;
  if (typeof required.value === "string") return !secretText.test(required.value);
  if (typeof required.value !== "object" || required.value === null) return true;
  return Object.entries(required.value).every(([key, value]) => !secretKey.test(key) && inspectValue({ value, depth: required.depth + 1 }));
}
function unsafe<T>(): Outcome<T> { return { ok: false, error: { code: "invalid_input", message: "Display payload rejected", retryable: false } }; }
/** Parse a bounded snapshot before storing any server data in React. */
export function parseStudioSnapshot(required: { input: unknown }): Outcome<StudioSnapshot> {
  if (!isSafeUiValue({ value: required.input, maxCharacters: 262144 })) return unsafe();
  return parseBoundary({ schema: snapshotSchema, input: required.input });
}
/** Validate both the shared run envelope and its narrow studio display payload. */
export function parseStudioEvent(required: { input: unknown }): Outcome<{ event: RunEvent; payload: StudioPayload }> {
  const input = isSafeUiValue({ value: required.input, maxCharacters: 65536 }) ? required.input : withoutToolDetail({ input: required.input });
  if (!isSafeUiValue({ value: input, maxCharacters: 65536 })) return unsafe();
  const event = parseBoundary({ schema: runEventSchema, input });
  if (!event.ok) return event;
  const raw = normalizePayload({ event: event.value });
  const payload = parseBoundary({ schema: payloadSchema, input: raw });
  if (!payload.ok) return payload;
  return { ok: true, value: { event: event.value, payload: payload.value } };
}

/** Tool arguments and results are never reviewed here, so a deep or sensitive one hides its detail
 * instead of ending the run's display. Approval cards keep rejecting intact above and elsewhere.
 * @complexity O(characters) over one event of at most 8 MiB. */
function withoutToolDetail(required: { input: unknown }): unknown {
  const event = runEventSchema.safeParse(required.input);
  if (!event.success) return required.input;
  const call = toolRequestedPayloadSchema.safeParse(event.data.payload);
  if (call.success) return { ...event.data, payload: { ...call.data, call: { ...call.data.call, input: {} } } };
  const result = toolResultPayloadSchema.safeParse(event.data.payload);
  if (result.success && result.data.result.status === 'completed') return { ...event.data, payload: { ...result.data, result: { ...result.data.result, output: null } } };
  return required.input;
}

/** Adapt the real agent's text/terminal envelopes; sample display payloads remain compatible. */
function normalizePayload(required: { event: RunEvent }): unknown {
 const { event } = required;
 if (hasPayloadType({ payload: event.payload })) return event.payload;
 if (event.kind === 'delta') {
  const text = z.strictObject({ text: z.string().max(65536) }).safeParse(event.payload);
  return text.success ? { type: 'text_delta', text: text.data.text } : event.payload;
 }
 // Terminal events may carry the run's usage for the cost line; the cost line reads it from the server.
 const terminal = withoutUsage({ payload: event.payload });
 if (['started', 'ended', 'cancelled'].includes(event.kind) && z.strictObject({}).safeParse(terminal).success) return { type: 'status', text: '' };
 if (event.kind === 'error' && cliFailureSchema.safeParse(terminal).success) return { type: 'status', text: '' };
 if (event.kind === 'error' && z.strictObject({ code: z.string().max(100) }).safeParse(terminal).success) return { type: 'status', text: '' };
 return event.payload;
}
function withoutUsage(required: { payload: unknown }): unknown {
 const payload = required.payload;
 if (typeof payload !== 'object' || payload === null || Array.isArray(payload) || !('usage' in payload)) return payload;
 const { usage: _usage, ...rest } = payload as Record<string, unknown>;
 return rest;
}

/** Plugin identity and declared client extras are generic; vendor rules stay on the server. */
export const oauthPluginSchema = idSchema;
export const oauthStatusQuerySchema = z.union([z.strictObject({ pluginId: idSchema }), z.strictObject({ transactionId: displayId })]);
/** Server-provided sign-in URLs must be HTTPS and cannot embed user/password credentials. */
export const oauthChallengeSchema = sharedOAuthChallengeSchema.extend({ authorizationUrl: sharedOAuthChallengeSchema.shape.authorizationUrl.refine(value => {
  const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password;
}), expiresAt: sharedOAuthChallengeSchema.shape.expiresAt.max(8640000000000000) });
export type OAuthPlugin = z.infer<typeof oauthPluginSchema>;

/** Typed display payloads already identify their envelope; later schema parsing validates the value. */
function hasPayloadType(required: { payload: RunEvent['payload'] }): boolean {
 const { payload } = required;
 return typeof payload === 'object' && payload !== null && !Array.isArray(payload) && typeof payload.type === 'string';
}
