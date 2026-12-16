/** Sole public plugin entry; imports/factories perform no I/O or registration. */
export { createHubspotAdapter } from "./transport.js";
export { hubspotTools, hubspotEffects, hubspotApproval, commandSchema, encodeHubspotCommand, hubspotDigest } from "./commands.js";
export type { HubspotCommand, HubspotKind, HubspotRequest, HubspotApproval } from "./commands.js";
export type { HubspotConfiguration, HubspotCredentialPort, HubspotGatewayPort, HubspotAdapter, HubspotDependencies, HubspotInvocation, HubspotRecord, HubspotResult } from "./ports.js";
