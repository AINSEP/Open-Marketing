import { createHash } from "node:crypto";
import { z } from "zod";
import { callContextSchema, idSchema } from "@open-marketing/contracts";
import type { EffectEnvelope } from "@open-marketing/contracts";

/** Wire request after validation. The origin and Authorization header are fixed by the transport. */
export interface HubspotRequest { readonly method: "GET" | "POST" | "PATCH" | "DELETE"; readonly path: string; readonly body?: unknown }
/** Single writes use the normal write grant; bulk writes and deletes always need the exact card. */
export type HubspotApproval = "none" | "card";

const objectId = z.string().regex(/^\d{1,20}$/);
const propertyName = z.string().regex(/^[a-z][a-z0-9_]{0,99}$/);
const properties = z.record(propertyName, z.string().max(65536)).refine(value => { const size = Object.keys(value).length; return size >= 1 && size <= 40; });
const page = { limit: z.number().int().min(1).max(100).default(50), after: z.string().regex(/^\d{1,20}$/).optional() };
const email = z.email().max(254);
/** Closed command set. Unknown kinds and extra keys fail closed. */
export const commandSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("contacts_list"), ...page }),
  z.strictObject({ kind: z.literal("contacts_search"), query: z.string().min(1).max(200), ...page }),
  z.strictObject({ kind: z.literal("contact_create"), properties }),
  z.strictObject({ kind: z.literal("contact_update"), contactId: objectId, properties }),
  z.strictObject({ kind: z.literal("contacts_bulk_upsert"), contacts: z.array(z.strictObject({ email, properties: properties.optional() })).min(1).max(100) }),
  z.strictObject({ kind: z.literal("contact_delete"), contactId: objectId }),
  z.strictObject({ kind: z.literal("deals_list"), ...page }),
  z.strictObject({ kind: z.literal("deal_update"), dealId: objectId, properties }),
  z.strictObject({ kind: z.literal("note_log"), body: z.string().min(1).max(20000), contactId: objectId.optional(), dealId: objectId.optional() })
    .refine(value => value.contactId !== undefined || value.dealId !== undefined),
]);
export type HubspotCommand = z.infer<typeof commandSchema>;
export type HubspotKind = HubspotCommand["kind"];
/** Strict invocation envelope; unknown authority fields fail closed. */
export const invocationSchema = z.strictObject({ context: callContextSchema, operationId: idSchema, command: commandSchema });

const effectsByKind: Readonly<Record<HubspotKind, readonly EffectEnvelope["effects"][number][]>> = {
  contacts_list: ["read"], contacts_search: ["read"], deals_list: ["read"],
  contact_create: ["write"], contact_update: ["write"], deal_update: ["write"], note_log: ["write"],
  contacts_bulk_upsert: ["write"], contact_delete: ["destructive"],
};
/** Effect categories the server policy classifies. Reads run; writes and deletes use cards or grants. @complexity O(1). */
export function hubspotEffects(required: { kind: HubspotKind }): EffectEnvelope["effects"] { return [...effectsByKind[required.kind]]; }
/** Only bulk writes and deletes force the exact approval card. @complexity O(1). */
export function hubspotApproval(required: { kind: HubspotKind }): HubspotApproval {
  return required.kind === "contacts_bulk_upsert" || required.kind === "contact_delete" ? "card" : "none";
}
/** Tool table for the skill and capabilities.json. */
export const hubspotTools = (Object.keys(effectsByKind) as HubspotKind[]).map(name => ({ name, effects: effectsByKind[name], approval: hubspotApproval({ kind: name }) }));

const listProperties = "firstname,lastname,email,phone,company,lifecyclestage,hs_lead_status,dealname,amount,dealstage,closedate";
const noteAssociation = { contactId: 202, dealId: 214 } as const;
/** SHA-256 over JSON bytes for exact request binding. No I/O. @complexity O(b). */
export function hubspotDigest(required: { value: unknown }): string { return createHash("sha256").update(JSON.stringify(required.value)).digest("hex"); }
function listPath(required: { object: string; limit: number; after?: string; fields: string }): string {
  return "/crm/v3/objects/" + required.object + "?limit=" + required.limit + "&properties=" + required.fields + (required.after ? "&after=" + required.after : "");
}
function noteBody(required: { command: Extract<HubspotCommand, { kind: "note_log" }>; now: number }) {
  const { command } = required;
  const targets = (["contactId", "dealId"] as const).filter(key => command[key] !== undefined);
  return { properties: { hs_note_body: command.body, hs_timestamp: new Date(required.now).toISOString() },
    associations: targets.map(key => ({ to: { id: command[key] }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: noteAssociation[key] }] })) };
}
/** Pure encoding; every path part is a validated numeric id or fixed segment. @complexity O(n), n<=100.
 * @example encodeHubspotCommand({ command, now: 0 }) */
export function encodeHubspotCommand(required: { command: HubspotCommand; now: number }): HubspotRequest {
  const command = required.command;
  switch (command.kind) {
    case "contacts_list": return { method: "GET", path: listPath({ object: "contacts", limit: command.limit, after: command.after, fields: listProperties }) };
    case "deals_list": return { method: "GET", path: listPath({ object: "deals", limit: command.limit, after: command.after, fields: listProperties }) };
    case "contacts_search": return { method: "POST", path: "/crm/v3/objects/contacts/search",
      body: { query: command.query, limit: command.limit, properties: listProperties.split(","), ...(command.after ? { after: command.after } : {}) } };
    case "contact_create": return { method: "POST", path: "/crm/v3/objects/contacts", body: { properties: command.properties } };
    case "contact_update": return { method: "PATCH", path: "/crm/v3/objects/contacts/" + command.contactId, body: { properties: command.properties } };
    case "deal_update": return { method: "PATCH", path: "/crm/v3/objects/deals/" + command.dealId, body: { properties: command.properties } };
    case "contact_delete": return { method: "DELETE", path: "/crm/v3/objects/contacts/" + command.contactId };
    case "contacts_bulk_upsert": return { method: "POST", path: "/crm/v3/objects/contacts/batch/upsert",
      body: { inputs: command.contacts.map(contact => ({ idProperty: "email", id: contact.email, properties: { ...contact.properties, email: contact.email } })) } };
    case "note_log": return { method: "POST", path: "/crm/v3/objects/notes", body: noteBody({ command, now: required.now }) };
  }
}
