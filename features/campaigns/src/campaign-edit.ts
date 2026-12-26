import { idSchema, type CallContext, type CallOptions, type Outcome } from "@open-marketing/contracts";
import type { CampaignDependencies } from "./dependencies.js";
import { campaignImageIds, campaignRefSchema, duplicateCampaignSchema, updateCampaignSchema,
  type CampaignDuplicate, type CampaignEditReceipt, type CampaignRef, type CampaignUpdate } from "@open-marketing/campaign-wire";
import { checkRevision, editReceipt } from "./campaign-edit.rules.js";
import { type LocalCampaignPlan, type NeutralCampaignRecord } from "./neutral-launch.js";
import { localCreativeDigest, saveLocalCampaign } from "./save-local.js";
import { fail, parseBoundary, success } from "./rules.js";

type Edit<T> = { dependencies: CampaignDependencies; input: T & { context: CallContext } };

export async function editableCampaign({ dependencies, input }: Edit<CampaignRef>, optional?: CallOptions): Promise<Outcome<NeutralCampaignRecord>> {
  const { context, ...ref } = input;
  const parsed = parseBoundary({ schema: campaignRefSchema, input: ref });
  if (!parsed.ok) return parsed;
  const found = await dependencies.repo.getNeutral({ context, campaignId: ref.campaignId }, optional);
  if (!found.ok) return found;
  const checked = checkRevision({ record: found.value, expectedRevision: ref.expectedRevision });
  if (!checked.ok) return checked;
  if (!dependencies.deployed) return fail({ code: "unavailable", message: "Cannot check whether the campaign was sent" });
  const deployed = await dependencies.deployed({ context, campaignId: ref.campaignId, draftOperationId: checked.value.campaign.operationId }, optional);
  if (!deployed.ok) return deployed;
  return deployed.value ? deployedCampaignConflict() : checked;
}
export function deployedCampaignConflict() {
  return fail<never>({ code: "conflict", message: "This campaign was already sent to the ad platform. Duplicate it to make a changed copy." });
}

export async function updateCampaign({ dependencies, input }: Edit<CampaignUpdate>, optional?: CallOptions): Promise<Outcome<CampaignEditReceipt>> {
  const { context, ...body } = input;
  const parsed = parseBoundary({ schema: updateCampaignSchema, input: body });
  if (!parsed.ok) return parsed;
  const { patch, ...ref } = parsed.value;
  const current = await editableCampaign({ dependencies, input: { context, ...ref } }, optional);
  if (!current.ok) return current;
  const { dailySpendCap, targetCostPerLead, offer, ...changes } = patch;
  if (dailySpendCap && !current.value.localState) return fail({ code: "invalid_input", message: "Save this draft as Paused before adding a daily limit" });
  const campaign = await editedPlan({ dependencies, context, campaign: { ...current.value.campaign, ...changes }, refreshImages: !!changes.ads }, optional);
  if (!campaign.ok) return campaign;
  const saved = await dependencies.repo.updateNeutral({ context, ...ref, campaign: campaign.value, dailySpendCap, targetCostPerLead, offer }, optional);
  return saved.ok ? success({ value: editReceipt(saved.value) }) : saved;
}

async function editedPlan({ dependencies, context, campaign, refreshImages }: { dependencies: CampaignDependencies; context: CallContext;
  campaign: LocalCampaignPlan; refreshImages: boolean }, optional?: CallOptions): Promise<Outcome<LocalCampaignPlan>> {
  if (!refreshImages) return success({ value: campaign });
  const media = await localCreativeDigest({ context, localImage: dependencies.localImage, ids: campaignImageIds(campaign) }, optional);
  if (!media.ok) return media;
  if (media.value === undefined) delete campaign.creativeDigest;
  else campaign.creativeDigest = media.value;
  return success({ value: campaign });
}

export async function duplicateCampaign({ dependencies, input }: Edit<CampaignDuplicate & { operationId: string }>, optional?: CallOptions): Promise<Outcome<CampaignEditReceipt>> {
  const { context, operationId, ...body } = input;
  const parsed = parseBoundary({ schema: duplicateCampaignSchema, input: body });
  if (!parsed.ok) return parsed;
  const operation = parseBoundary({ schema: idSchema, input: operationId });
  if (!operation.ok) return operation;
  const found = await dependencies.repo.getNeutral({ context, campaignId: parsed.value.campaignId }, optional);
  if (!found.ok) return found;
  if (!found.value) return fail({ code: "forbidden", message: "Campaign unavailable in scope" });
  const { campaign, localState, dailySpendCap, targetCostPerLead, offer } = found.value;
  if (campaign.operationId === operationId) return fail({ code: "conflict", message: "Copying requires a fresh operation ID" });
  const name = parsed.value.name ?? campaign.name.slice(0, 193).replace(/[\uD800-\uDBFF]$/u, "") + " (copy)";
  const saved = await saveLocalCampaign({ dependencies, input: { context, campaign: { ...campaign, operationId, name }, localState, dailySpendCap, targetCostPerLead, offer } }, optional);
  return saved.ok ? success({ value: editReceipt(saved.value) }) : saved;
}

export async function deleteCampaign(required: Edit<CampaignRef>, optional?: CallOptions): Promise<Outcome<CampaignEditReceipt>> {
  const current = await editableCampaign(required, optional);
  if (!current.ok) return current;
  const removed = await required.dependencies.repo.deleteNeutral(required.input, optional);
  return removed.ok ? success({ value: editReceipt(current.value) }) : removed;
}
