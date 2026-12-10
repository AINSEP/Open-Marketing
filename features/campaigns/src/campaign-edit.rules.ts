import type { z } from "zod";
import type { NeutralCampaignRecord } from "./neutral-launch.js";
import { campaignMissingItemSchema, type CampaignEditReceipt } from "@open-marketing/campaign-wire";
import { fail, success } from "./rules.js";

export function missingItems({ campaign }: Pick<NeutralCampaignRecord, "campaign">): z.infer<typeof campaignMissingItemSchema>[] {
  const { ads, targets } = campaign;
  const missing: z.infer<typeof campaignMissingItemSchema>[] = [];
  if (!ads.length || ads.some(ad => !ad.creativeId)) missing.push("image");
  if (!ads.length || ads.some(ad => !ad.destinationUrl)) missing.push("link");
  if (!targets.length) missing.push("ad account");
  return missing;
}
export function checkMissingItems(record: Pick<NeutralCampaignRecord, "campaign">) {
  const missing = missingItems(record);
  return missing.length ? fail({ code: "invalid_input", message: "Missing: " + missing.join(", ") }) : success({ value: undefined });
}

export function revisionConflict() {
  return fail<never>({ code: "conflict", message: "This campaign changed while you were editing. Reload the latest version before saving." });
}

export function checkRevision({ record, expectedRevision }: { record: NeutralCampaignRecord | null | undefined; expectedRevision: number }) {
  if (!record) return fail<never>({ code: "forbidden", message: "Campaign unavailable in scope" });
  return (record.revision ?? 0) === expectedRevision ? success({ value: record }) : revisionConflict();
}
export function editReceipt({ campaignId, revision = 0, localState = "draft" }: Pick<CampaignEditReceipt, "campaignId"> & Partial<CampaignEditReceipt>): CampaignEditReceipt {
  return { campaignId, revision, localState };
}
