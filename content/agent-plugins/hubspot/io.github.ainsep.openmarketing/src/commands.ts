import { createHash } from "node:crypto";
import { z } from "zod";
import { callContextSchema, definePluginTools, idSchema } from "@open-marketing/contracts";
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
const toolDescriptions: Readonly<Record<string, string>> = {
  accounts_discover: "Read the connected HubSpot portal ID so it can be bound as the account.",
  contacts_list: "List HubSpot contacts (cursor paging).", contacts_search: "Search HubSpot contacts by text.",
  contact_create: "Create one HubSpot contact.", contact_update: "Update properties on one HubSpot contact.",
  contacts_bulk_upsert: "Create or update up to 100 HubSpot contacts matched by email.",
  contact_delete: "Archive one HubSpot contact. Always needs the exact approval card.",
  deals_list: "List HubSpot deals (cursor paging).", deal_update: "Update properties on one HubSpot deal.", note_log: "Log a note on a HubSpot contact and/or deal.",
};
/** Closed command set. Unknown kinds and extra keys fail closed. */
export const commandSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("accounts_discover") }),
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
  accounts_discover: ["read"], contacts_list: ["read"], contacts_search: ["read"], deals_list: ["read"],
  contact_create: ["write"], contact_update: ["write"], deal_update: ["write"], note_log: ["write"],
  contacts_bulk_upsert: ["write"], contact_delete: ["destructive"],
};
/** Effect categories the server policy classifies. Deletes use exact approval. @complexity O(1). */
export function hubspotEffects(required: { kind: HubspotKind }): EffectEnvelope["effects"] { return [...effectsByKind[required.kind]]; }
/** Deletes require an exact approval card. @complexity O(1). */
export function hubspotApproval(required: { kind: HubspotKind }): HubspotApproval {
  return required.kind === "contact_delete" ? "card" : "none";
}
/** Tool table for the skill and capabilities.json. */
export const hubspotTools = (Object.keys(effectsByKind) as HubspotKind[]).map(name => ({ name, effects: effectsByKind[name], approval: hubspotApproval({ kind: name }) }));
/** The host matches tools to the declared capability IDs. */
export function hubspotCapabilityId(required: { kind: HubspotKind }): string {
  const effects = effectsByKind[required.kind];
  if (required.kind === "contacts_bulk_upsert") return "crm.records-bulk-write.v1";
  if (effects.includes("destructive")) return "crm.records-delete.v1";
  return effects.includes("write") ? "crm.records-write.v1" : "crm.records-read.v1";
}
/** Host account binding calls every plugin's accounts_discover with { accountId? }, never a command kind. */
export const accountDiscoveryInputSchema = z.strictObject({ accountId: objectId.optional() });
/** Standard host tool ABI. Reads need only a connection; writes need the bound portal account. */
export const { tools, parseTool } = definePluginTools({ tools: commandSchema.options.map(schema => {
  const kind = schema.shape.kind.value;
  return { name: kind, description: toolDescriptions[kind]!, effects: [...effectsByKind[kind]], capabilityId: hubspotCapabilityId({ kind }),
    ...(effectsByKind[kind].every(effect => effect === "read") ? { connectionOnly: true as const } : {}),
    inputSchema: kind === "accounts_discover" ? accountDiscoveryInputSchema : schema };
}) });
/** The validated tool input as one command; discovery's input names no kind. @complexity O(1). */
export function toolCommand(required: { name: string; input: unknown }): HubspotCommand {
  return required.name === "accounts_discover" ? { kind: "accounts_discover" } : required.input as HubspotCommand;
}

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
    case "accounts_discover": return { method: "GET", path: "/account-info/v3/details" };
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

/** Sync reuses the manifest's record tools. Only saved contact coordinates cross this seam.
 * Never map a subscription, opt-in, lifecycle stage or deletion from contact properties. */
export function contactSyncCommand(input: { action: "list"; cursor?: string } | { action: "find"; email: string } | { action: "save"; remoteId?: string; email: string; phone?: string }) {
  if (input.action === "list") return { name: "contacts_list", args: { kind: "contacts_list", limit: 25, ...(input.cursor && { after: input.cursor }) } };
  if (input.action === "find") return { name: "contacts_search", args: { kind: "contacts_search", limit: 25, query: input.email } };
  const properties = { email: input.email, ...(input.phone && { phone: input.phone }) };
  return input.remoteId ? { name: "contact_update", args: { kind: "contact_update", contactId: input.remoteId, properties } }
    : { name: "contact_create", args: { kind: "contact_create", properties } };
}
