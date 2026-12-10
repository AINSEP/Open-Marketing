import type { CallContext, CallOptions, ClockPort, IdPort, ObserverPort, Outcome } from "@open-marketing/contracts";
import type { CampaignRepoPort, CampaignCapabilityPort, CampaignAssetPort, CampaignSafetyPort, CampaignJobPort, CampaignAuditPort } from "./ports.js";
/** Factory dependencies are supplied by server composition, never constructed here. */
export interface CampaignDependencies {
  repo: CampaignRepoPort;
  capabilities: CampaignCapabilityPort;
  assets: CampaignAssetPort;
  /** Scoped local Media read. It never fetches a URL or invokes an ad integration. */
  localImage?: (input: { context: CallContext; assetId: string }, options?: CallOptions) => Promise<Outcome<{ sha256: string }>>;
  /** Check for any deployment or an in-flight send review from the scoped caller. */
  deployed?: (input: { context: CallContext; campaignId: string; draftOperationId: string }, options?: CallOptions) => Promise<Outcome<boolean>>;
  safety: CampaignSafetyPort;
  jobs: CampaignJobPort;
  clock: ClockPort;
  ids: IdPort;
  audit: CampaignAuditPort;
}
export interface CampaignInstrumentation { observer?: ObserverPort }
