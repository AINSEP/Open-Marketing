import { campaignSummarySchema } from '@open-marketing/campaign-wire';
import { nativeCommandPayloadSchema, agentPluginsPayloadSchema, assistantFailureDetailSchema, cliFailureSchema, reportedUsageSchema, a2uiSurfacePayloadSchema, idSchema, oauthChallengeSchema as sharedOAuthChallengeSchema, studioContributionsSchema } from '@open-marketing/contracts';
import { z } from "zod";
import { toolRequestedPayloadSchema, toolResultPayloadSchema, approvalPayloadSchema, chatMessageSchema, confirmationCardSchema, navigationActionSchema, navigationTargetSchema, studioNavigationTargetSchema, moneySchema, runEventSchema, parseBoundary } from "@open-marketing/contracts";
import type { Outcome, RunEvent } from "@open-marketing/contracts";
import { displayId, leadDisplaySchema, leadStageRequestSchema, oauthClientSetSchema, pluginOAuthStatusSchema } from "./lead-oauth.js";
import type { LeadDisplay, LeadStageRequest, OAuthClientRequest, OAuthClientStatus, OAuthStatus } from "./lead-oauth.js";
import { snapshotPagesSchema } from "./snapshot-pages.js";
export { leadDisplaySchema, leadStageRequestSchema, oauthClientSetSchema, pluginOAuthStatusSchema };
export type { LeadDisplay, LeadStageRequest, OAuthClientRequest, OAuthClientStatus, OAuthStatus };
import type { StudioPayload, StudioSnapshot } from "./types.js";

// Legacy rows remain required; add-on rows are optional and unknown route keys still fail.
const snapshotRows = z.record(z.string(), z.array(campaignSummarySchema).max(100))
  .refine(rows => Object.keys(rows).every(target => studioNavigationTargetSchema.safeParse(target).success))
  .refine(rows => navigationTargetSchema.options.every(target => target in rows));
const snapshotSchema = z.strictObject({
  workspace: z.string().max(100), mode: z.enum(["sample", "connected", "unavailable"]),
  metrics: z.array(z.strictObject({ label: z.string().max(100), value: z.string().max(100), detail: z.string().max(200) })).max(12),
  rows: snapshotRows, messages: z.array(chatMessageSchema).max(200), cards: z.array(confirmationCardSchema).max(50),
  allowance: z.strictObject({ daily: moneySchema, remaining: moneySchema, timezone: z.string().max(100) }),
  contributions: studioContributionsSchema,
  pages: snapshotPagesSchema.optional(),
});
const payloadSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("message"), message: chatMessageSchema }),
  z.strictObject({ type: z.literal("navigation"), action: navigationActionSchema }),
  z.strictObject({ type: z.literal("status"), text: z.string().max(1024) }),
  z.strictObject({ type: z.literal("text_delta"), text: z.string().max(65536) }),
  toolRequestedPayloadSchema, toolResultPayloadSchema, approvalPayloadSchema, a2uiSurfacePayloadSchema, agentPluginsPayloadSchema, nativeCommandPayloadSchema,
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
  if ((event.value.kind === 'native_command') !== (payload.value.type === 'native_command')) return unsafe();
  if ((event.value.kind === 'agent_plugins') !== (payload.value.type === 'agent_plugins')) return unsafe();
  return { ok: true, value: { event: event.value, payload: payload.value } };
}

/** Tool arguments and results are never reviewed here, so a deep or sensitive one hides its detail
 * instead of ending the run's display. Approval cards keep rejecting intact above and elsewhere.
 * @complexity O(characters) over one event of at most 8 MiB. */
function withoutToolDetail(required: { input: unknown }): unknown {
  const event = runEventSchema.safeParse(required.input);
  if (!event.success) return required.input;
  const command = nativeCommandPayloadSchema.safeParse(event.data.payload).data;
  if (command) {
    const { command: _detail, ...summary } = command;
    return { ...event.data, payload: summary };
  }
  const call = toolRequestedPayloadSchema.safeParse(event.data.payload);
  if (call.success) return { ...event.data, payload: { ...call.data, call: { ...call.data.call, input: {} } } };
  const result = toolResultPayloadSchema.safeParse(event.data.payload);
  if (result.success && result.data.result.status === 'completed') return { ...event.data, payload: { ...result.data, result: { ...result.data.result, output: null } } };
  return required.input;
}

const endedPayloadSchema = z.strictObject({ usage: reportedUsageSchema.optional() });
const errorPayloadSchema = z.union([cliFailureSchema, endedPayloadSchema.extend({ code: z.string().max(100), detail: assistantFailureDetailSchema.optional() })]);

/** Adapt the real agent's text/terminal envelopes; sample display payloads remain compatible. */
function normalizePayload(required: { event: RunEvent }): unknown {
 const { event } = required;
 if (hasPayloadType({ payload: event.payload })) return event.payload;
 if (event.kind === 'delta') {
  const text = z.strictObject({ text: z.string().max(65536) }).safeParse(event.payload);
  return text.success ? { type: 'text_delta', text: text.data.text } : event.payload;
 }
 if (['started', 'cancelled'].includes(event.kind) && z.strictObject({}).safeParse(event.payload).success) return { type: 'status', text: '' };
 if (event.kind === 'ended' && endedPayloadSchema.safeParse(event.payload).success) return { type: 'status', text: '' };
 if (event.kind === 'error' && errorPayloadSchema.safeParse(event.payload).success) return { type: 'status', text: '' };
 return event.payload;
}

export const oauthStatusQuerySchema = z.union([z.strictObject({ pluginId: idSchema }), z.strictObject({ transactionId: displayId })]);
/** Server-provided sign-in URLs must be HTTPS and cannot embed user/password credentials. */
export const oauthChallengeSchema = sharedOAuthChallengeSchema.extend({ authorizationUrl: sharedOAuthChallengeSchema.shape.authorizationUrl.refine(value => {
  const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password;
}), expiresAt: sharedOAuthChallengeSchema.shape.expiresAt.max(8640000000000000) });

/** Typed display payloads already identify their envelope; later schema parsing validates the value. */
function hasPayloadType(required: { payload: RunEvent['payload'] }): boolean {
 const { payload } = required;
 return typeof payload === 'object' && payload !== null && !Array.isArray(payload) && typeof payload.type === 'string';
}
