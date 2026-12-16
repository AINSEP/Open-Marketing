import type { CallContext, CallOptions, Outcome } from "@open-marketing/contracts";
import { pauseCampaignSchema, type CampaignPause, type CampaignPauseReceipt } from "@open-marketing/campaign-wire";
import type { CampaignDependencies } from "./dependencies.js";
import { fail, parseBoundary, success } from "./rules.js";

type Pause = { dependencies: CampaignDependencies; input: CampaignPause & { context: CallContext; operationId: string } };

/** Pause one already-sent campaign. The provider readback decides the receipt; this never
 * starts spend and never retries an unknown cut. @complexity One scoped read, one cut call. */
export async function pauseCampaign(required: Pause, optional?: CallOptions): Promise<Outcome<CampaignPauseReceipt>> {
  const { dependencies, input } = required;
  const { context, operationId, ...ref } = input;
  const parsed = parseBoundary({ schema: pauseCampaignSchema, input: ref });
  if (!parsed.ok) return parsed;
  const record = await dependencies.repo.getNeutral({ context, campaignId: parsed.value.campaignId }, optional);
  if (!record.ok) return record;
  if (!record.value) return fail({ code: "forbidden", message: "Campaign unavailable in scope" });
  const targets = record.value.campaign.targets;
  if (targets.length !== 1) return fail({ code: "invalid_input", message: "Pause one destination campaign at a time" });
  const sent = await sentCheck({ dependencies, context, campaignId: parsed.value.campaignId, draftOperationId: record.value.campaign.operationId }, optional);
  if (!sent.ok) return sent;
  const [target] = targets;
  const cut = await dependencies.capabilities.pause({ context, campaignId: parsed.value.campaignId, connectionId: target.connectionId,
    accountId: target.accountId, deploymentOperationId: parsed.value.deploymentOperationId, operationId }, optional);
  if (!cut.ok) return cut;
  return success({ value: { campaignId: parsed.value.campaignId, operationId,
    status: cut.value.configured === "paused" ? "paused" : "unknown", configured: cut.value.configured } });
}

async function sentCheck(required: { dependencies: CampaignDependencies; context: CallContext; campaignId: string; draftOperationId: string }, optional?: CallOptions): Promise<Outcome<void>> {
  const { deployed } = required.dependencies;
  if (!deployed) return success({ value: undefined });
  const sent = await deployed({ context: required.context, campaignId: required.campaignId, draftOperationId: required.draftOperationId }, optional);
  if (!sent.ok) return sent;
  return sent.value ? success({ value: undefined }) : fail({ code: "conflict", message: "Send this campaign to the ad platform before pausing it there" });
}
