/** Sole public plugin entry; imports/factories perform no I/O or registration. */
export { createHubspotAdapter, createTools } from "./transport.js";
export { hubspotTools, hubspotEffects, hubspotApproval, commandSchema, encodeHubspotCommand, hubspotDigest, hubspotCapabilityId, tools, parseTool } from "./commands.js";
export type { HubspotCommand, HubspotKind, HubspotRequest, HubspotApproval } from "./commands.js";
export type { HubspotConfiguration, HubspotCredentialPort, HubspotGatewayPort, HubspotAdapter, HubspotDependencies, HubspotInvocation, HubspotRecord, HubspotResult } from "./ports.js";

/** Sync reuses the manifest's record tools. Only saved contact coordinates cross this seam.
 * Never map a subscription, opt-in, lifecycle stage or deletion from contact properties. */
export function contactSyncCommand(input: { action: "list"; cursor?: string } | { action: "find"; email: string } | { action: "save"; remoteId?: string; email: string; phone?: string }) {
  if (input.action === "list") return { name: "contacts_list", args: { kind: "contacts_list", limit: 25, ...(input.cursor && { after: input.cursor }) } };
  if (input.action === "find") return { name: "contacts_search", args: { kind: "contacts_search", limit: 25, query: input.email } };
  const properties = { email: input.email, ...(input.phone && { phone: input.phone }) };
  return input.remoteId ? { name: "contact_update", args: { kind: "contact_update", contactId: input.remoteId, properties } }
    : { name: "contact_create", args: { kind: "contact_create", properties } };
}
