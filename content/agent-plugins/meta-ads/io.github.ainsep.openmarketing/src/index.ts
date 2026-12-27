/** Server-only Meta plugin entry. Importing it starts no process, service, network call or timer. */
export { translateCampaign, lifetimeBudgets, savedAudienceExclusions } from "./campaign-translation.js";
export { deployCampaignPaused, readCampaignDeployment, campaignDeploymentPlanSchema } from "./campaign-deployment.js";
export type { MetaDeploymentResult } from "./campaign-deployment.js";
export type { CampaignTranslationInput, MetaPausedPlan } from "./campaign-translation.js";
export { createMetaAdsAdapter, createHostedMetaGateway } from "./adapter.js";
export type { MetaAdsAdapter, MetaInvocationResult } from "./adapter.js";
export { commandSchema, invocationSchema, encodeCommand } from "./commands.js";
export type { MetaCommand, MetaInvocation, EncodedCommand } from "./commands.js";
export { createUnavailableMetaEvidence, bindingSchema, verifyBinding } from "./evidence.js";
export type { MetaBinding } from "./evidence.js";
export type { MetaCall, MetaEvidencePort, MetaSchemaPort, MetaGatewayPort, MetaFederationHostPort } from "./ports.js";
export { decodeMetaHierarchy, decodeMetaLimit } from "./readback.js";
export type { MetaHierarchyObservation, MetaLimitReadback } from "./readback.js";
export { mapMetaHaltStop } from "./stop.js";
export type { MetaStopMapping } from "./stop.js";
export { mapMetaIdentifiers } from "./capi-normalization.js";
export type { MetaUserData, NormalizedMetaIdentifiers } from "./capi-normalization.js";
export { createConversionDelivery, decodeMetaCapiAcknowledgement } from "./capi.js";
export type { MetaCapiBackend, MetaCapiConfiguration, MetaConversionAuthorityPort, MetaCapiRequest, MetaConversionInput, MetaCapiPayload, MetaConversionOutcome } from "./capi.js";
export { decodeMetaSpendSnapshot, decimalToMinor } from "./reporting.js";
export type { MetaReportQuery, MetaAccountMetadata, MetaSpendSnapshot } from "./reporting.js";
export { tools, parseTool, createTools, invokeMetaInstagram, metaInstagramCommandSchema, metaInstagramPostSchema } from "./instagram.js";
export type { MetaInstagramRequest, MetaInstagramPost, MetaInstagramConfiguration, MetaInstagramGraphRequest, MetaInstagramDispatch, MetaInstagramWait, MetaInstagramResult, MetaInstagramPublishResult } from "./instagram.js";
export { createMetaInstagramFetchDispatch } from "./instagram-fetch.js";
export type { MetaInstagramFetchCredentials } from "./instagram-fetch.js";
export { createCampaignActivationCapabilities, createReadCapabilities } from "./read-capabilities.js";
export { metricMapping } from "./metrics.js";
export { createOAuthExchange } from "./oauth-exchange.js";
export { decodeActivationMutation } from "./campaign-activation-evidence.js";

import type { PluginCapabilityDependencies } from "@open-marketing/contracts";
import { createPageImagePublisher } from "./page-image-post.js";
import { createCapabilities as advertisingCapabilities } from "./read-capabilities.js";

export function createCapabilities(dependencies: PluginCapabilityDependencies) {
  return { ...advertisingCapabilities(dependencies), "organic.publish-image.v1": createPageImagePublisher(dependencies) };
}
