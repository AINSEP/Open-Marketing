/** Sole public plugin entry; imports/factories perform no I/O or registration. */
export { createHubspotAdapter, createTools } from "./transport.js";
export { hubspotTools, hubspotEffects, hubspotApproval, commandSchema, encodeHubspotCommand, hubspotDigest, hubspotCapabilityId, tools, parseTool } from "./commands.js";
export type { HubspotCommand, HubspotKind, HubspotRequest, HubspotApproval } from "./commands.js";
export type { HubspotConfiguration, HubspotCredentialPort, HubspotGatewayPort, HubspotAdapter, HubspotDependencies, HubspotInvocation, HubspotRecord, HubspotResult } from "./ports.js";

export { synchronizeContacts } from "./contact-sync.js";
export { contactSyncCommand } from "./commands.js";
