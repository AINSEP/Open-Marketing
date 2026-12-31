import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { pluginConfigurationSchema, scopeSchema } from "@open-marketing/contracts";
import type { CallOptions, Outcome, PluginCapabilityDependencies } from "@open-marketing/contracts";
import { parseCredential } from "./transport.js";
import type { Credential } from "./transport.js";
import { vendorIdSchema } from "./commands.js";

/** Trusted installation binding; tokens/verify-token are not webhook signing secrets. */
export const whatsappWebhookConfigurationSchema = z.strictObject({ scope: scopeSchema, wabaId: vendorIdSchema, phoneNumberId: vendorIdSchema });
export type WhatsAppWebhookConfiguration = z.infer<typeof whatsappWebhookConfigurationSchema>;
const optOutWordsSchema = z.array(z.string().min(1).max(128)).max(100);
const builtInOptOutWords = new Set([
  "STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "REVOKE", "OPTOUT", "STOPPROMOTIONS", "DETENERPROMOCIONES",
]);
const phone = z.string().regex(/^[1-9][0-9]{7,14}$/);
const identifier = z.string().min(1).max(512);
const timestamp = z.string().regex(/^[0-9]{1,12}$/).refine(value => Number(value) <= 253402300799);
const status = z.enum(["sent", "delivered", "read", "failed"]);
/** Verified withdrawals, bounded text replies and provider receipts. */
export const whatsappWebhookEventSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("stop"), eventId: z.string().min(1).max(544), waId: identifier.optional(), userId: identifier.optional(), providerMessageId: identifier.optional(), recipient: z.string().max(16).optional(), occurredAt: z.iso.datetime() }),
  z.strictObject({ kind: z.literal("reply"), eventId: z.string().min(1).max(544), channel: z.literal("whatsapp"), providerMessageId: identifier,
    sender: z.string().regex(/^\+[1-9][0-9]{7,14}$/), text: z.string().min(1).max(1600), occurredAt: z.iso.datetime().optional() }),
  z.strictObject({ kind: z.literal("delivery"), eventId: z.string().min(1).max(544), providerMessageId: identifier, recipient: z.string().max(16), occurredAt: z.iso.datetime(), status }),
]);
export type WhatsAppWebhookEvent = z.infer<typeof whatsappWebhookEventSchema>;
const deliveryStatusSchema = z.object({ id: identifier, recipient_id: phone, status, timestamp });
const valueSchema = z.object({ metadata: z.object({ phone_number_id: vendorIdSchema }),
  messages: z.array(z.object({ id: identifier, from: phone, timestamp, type: z.string().max(64), text: z.object({ body: z.string().max(4096) }).optional(),
    button: z.object({ text: z.string().max(4096).optional(), payload: z.string().max(4096).optional() }).optional() })).max(100).optional(),
  statuses: z.array(z.object({ status: z.string().max(64) }).passthrough()).max(100).optional() });
const preferenceValueSchema = z.object({ metadata: valueSchema.shape.metadata,
  user_preferences: z.array(z.object({ category: z.string().max(100), value: z.string().max(100) }).passthrough()).max(100) });
const preferenceSchema = z.object({ wa_id: identifier.optional(), user_id: identifier.optional(), category: z.literal("marketing_messages"), value: z.literal("stop"),
  timestamp: z.union([z.number().int().min(0).max(253402300799), timestamp]).transform(value => Number(value)) });
const payloadSchema = z.object({ object: z.literal("whatsapp_business_account"), entry: z.array(z.object({ id: vendorIdSchema,
  changes: z.array(z.object({ field: z.string().max(100), value: z.unknown() })).max(100) })).max(100) });

/** Authenticate exact bytes using fresh call-local credentials before parsing or projection.
 * Returns normalized events. The host owns durable STOP suppression.
 * @example ingestWebhook({ dependencies, rawBody, headers, path }, { signal });
 * @complexity O(b+n), b<=256KiB and total messages/statuses/preferences<=100; no egress. */
export async function ingestWebhook(required: { dependencies: PluginCapabilityDependencies; rawBody: Uint8Array;
  headers: Readonly<Record<string, string | undefined>>; path: string;
}, optional?: CallOptions): Promise<Outcome<{ events: readonly (WhatsAppWebhookEvent & { channel: "whatsapp" })[] }>> {
  try {
    if (optional?.signal?.aborted) return failure({ code: "cancelled" });
    if (required.rawBody.byteLength > 262144) return failure({ code: "limit_exceeded" });
    const binding = await webhookBinding(required, optional);
    if (!binding.ok) return binding;
    const { appSecret } = binding.value.card;
    if (!appSecret || !authentic({ rawBody: required.rawBody, signature: required.headers["x-hub-signature-256"], secret: appSecret })) return failure({ code: "unauthenticated" });
    const payload = payloadSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(required.rawBody)));
    const events = project({ configuration: binding.value.configuration, payload,
      optOutWords: configuredOptOutWords({ configuration: required.dependencies.configuration }) });
    if (!events) return failure({ code: "forbidden" });
    return { ok: true, value: { events: events.map(event => ({ ...event, channel: "whatsapp" as const })) } };
  } catch { return failure({ code: "invalid_input" }); }
}

const challengeSchema = z.strictObject({
  "hub.mode": z.literal("subscribe"), "hub.verify_token": z.string().min(1).max(4096),
  "hub.challenge": z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/),
});

/** Verify a subscription challenge using the saved token and a fixed-size comparison. */
export async function verifyWebhookChallenge(required: { dependencies: PluginCapabilityDependencies; query: unknown }, optional?: CallOptions): Promise<Outcome<{ body: string }>> {
  const refusal = failure({ code: "forbidden" });
  try {
    const query = challengeSchema.safeParse(required.query);
    if (!query.success || optional?.signal?.aborted) return refusal;
    const binding = await webhookBinding(required, optional);
    if (!binding.ok || optional?.signal?.aborted) return refusal;
    const token = binding.value.card.webhookVerifyToken;
    if (!token) return refusal;
    const expected = createHash("sha256").update(token).digest();
    const received = createHash("sha256").update(query.data["hub.verify_token"]).digest();
    if (!timingSafeEqual(expected, received)) return refusal;
    return { ok: true, value: { body: query.data["hub.challenge"] } };
  } catch { /* Unverifiable webhook input must be refused. */ return refusal; }
}

/** WABA/phone facts and webhook secrets come from the credential.
 * @complexity One broker read, O(c) bounded card. */
async function webhookBinding(required: { dependencies: PluginCapabilityDependencies }, optional?: CallOptions): Promise<Outcome<{ configuration: WhatsAppWebhookConfiguration; card: Credential }>> {
  const c = pluginConfigurationSchema.parse(required.dependencies.configuration);
  const envelope = await required.dependencies.credentials.access({ connectionId: c.connectionId, accountId: c.accountId }, optional);
  if (!envelope.ok) return failure({ code: "unauthenticated" });
  const credential = parseCredential({ envelope: envelope.value });
  if (!credential.ok) return credential;
  const card = credential.value;
  if (card.wabaId !== c.accountId || !card.phoneNumberId) return failure({ code: "forbidden" });
  if (card.expiresAt !== undefined && card.expiresAt <= required.dependencies.clock.now({})) return failure({ code: "unauthenticated" });
  return { ok: true, value: { card,
    configuration: whatsappWebhookConfigurationSchema.parse({ scope: c.scope, wabaId: card.wabaId, phoneNumberId: card.phoneNumberId }) } };
}
function authentic(required: { rawBody: Uint8Array; signature: string | undefined; secret: string }): boolean {
  if (!required.signature?.match(/^sha256=[a-fA-F0-9]{64}$/)) return false;
  const actual = Buffer.from(required.signature.slice(7), "hex");
  const expected = createHmac("sha256", required.secret).update(required.rawBody).digest();
  return timingSafeEqual(actual, expected);
}
/** Validate all assets and total count before returning events; a late foreign/invalid item rejects all. */
function project(required: { configuration: WhatsAppWebhookConfiguration; payload: z.infer<typeof payloadSchema>; optOutWords: ReadonlySet<string> }): readonly WhatsAppWebhookEvent[] | null {
  const { configuration: c, payload } = required;
  if (payload.entry.some(e => e.id !== c.wabaId)) return null;
  const changes = payload.entry.flatMap(e => e.changes);
  const values = changes.filter(change => change.field === "messages").map(change => valueSchema.parse(change.value));
  const preferences = changes.filter(change => change.field === "user_preferences").map(change => preferenceValueSchema.parse(change.value));
  if ([...values, ...preferences].some(v => v.metadata.phone_number_id !== c.phoneNumberId)) return null;
  const total = values.reduce((sum, v) => sum + (v.messages?.length ?? 0) + (v.statuses?.length ?? 0), 0)
    + preferences.reduce((sum, v) => sum + v.user_preferences.length, 0);
  if (total > 100) return null;
  return [...values.flatMap(value => eventsFor({ value, optOutWords: required.optOutWords })), ...preferences.flatMap(value => preferenceEvents({ configuration: c, value }))];
}
/** Skip future status variants; validate known receipts before projecting the signed batch. */
function eventsFor(required: { value: z.infer<typeof valueSchema>; optOutWords: ReadonlySet<string> }): WhatsAppWebhookEvent[] {
  const value = required.value;
  const receipts: WhatsAppWebhookEvent[] = (value.statuses ?? []).filter(s => status.safeParse(s.status).success).map(s => deliveryStatusSchema.parse(s)).map(s => ({ kind: "delivery", eventId: s.id + ":" + s.status,
    providerMessageId: s.id, recipient: "+" + s.recipient_id, occurredAt: new Date(Number(s.timestamp) * 1000).toISOString(), status: s.status }));
  return [...receipts, ...(value.messages ?? []).flatMap(message => incomingEvents({ message, optOutWords: required.optOutWords }))];
}
type IncomingMessage = NonNullable<z.infer<typeof valueSchema>["messages"]>[number];
function incomingEvents(required: { message: IncomingMessage; optOutWords: ReadonlySet<string> }): WhatsAppWebhookEvent[] {
  const m = required.message;
  const occurredAt = new Date(Number(m.timestamp) * 1000).toISOString();
  if (isOptOut(required)) return [{ kind: "stop", eventId: m.id + ":stop", waId: m.from, providerMessageId: m.id, recipient: "+" + m.from, occurredAt }];
  if (m.type !== "text" || !m.text?.body) return [];
  return [{ kind: "reply", eventId: m.id + ":reply", channel: "whatsapp", providerMessageId: m.id,
    sender: "+" + m.from, text: m.text.body.slice(0, 1600).toWellFormed(), occurredAt }];
}
/** Project only marketing withdrawals; no message ID or E.164 number is invented.
 * Replay identity binds the installation, identity kind/value, preference and vendor time.
 * @complexity O(n), at most 100 preferences; no I/O or consent restoration. */
function preferenceEvents(required: { configuration: WhatsAppWebhookConfiguration; value: z.infer<typeof preferenceValueSchema> }): WhatsAppWebhookEvent[] {
  const c = required.configuration;
  return required.value.user_preferences.filter(p => p.category === "marketing_messages" && p.value === "stop" && (p.wa_id !== undefined || p.user_id !== undefined))
    .map(p => preferenceSchema.parse(p)).map(p => ({ kind: "stop", ...(p.wa_id !== undefined ? { waId: p.wa_id } : { userId: p.user_id }),
      eventId: createHash("sha256").update(JSON.stringify([c.scope.ownerId, c.scope.workspaceId, c.wabaId, c.phoneNumberId, p.wa_id !== undefined ? "wa_id" : "user_id", p.wa_id ?? p.user_id, p.category, p.value, p.timestamp])).digest("hex"),
      occurredAt: new Date(p.timestamp * 1000).toISOString() }));
}
function normalizeOptOutWord(required: { value?: string | undefined }): string {
  return required.value?.toUpperCase().replace(/[\p{P}\s]/gu, "") ?? "";
}

/** Invalid settings leave the built-in withdrawals available. Normalize once per batch. */
function configuredOptOutWords(required: { configuration: PluginCapabilityDependencies["configuration"] }): ReadonlySet<string> {
  const parsed = optOutWordsSchema.safeParse(required.configuration.settings.optOutWords);
  const words = (parsed.data ?? []).map(value => normalizeOptOutWord({ value })).filter(Boolean);
  return new Set([...builtInOptOutWords, ...words]);
}

/** Match whole normalized values; button text and payload are independent signals. */
function isOptOut(required: { message: IncomingMessage; optOutWords: ReadonlySet<string> }): boolean {
  const m = required.message;
  const values = m.type === "button" ? [m.button?.text, m.button?.payload] : [m.type === "text" ? m.text?.body : undefined];
  return values.some(value => required.optOutWords.has(normalizeOptOutWord({ value })));
}
function failure(required: { code: "invalid_input" | "forbidden" | "unauthenticated" | "cancelled" | "limit_exceeded" }): Outcome<never> {
  return { ok: false, error: { code: required.code, message: "WhatsApp webhook " + required.code, retryable: false } };
}
