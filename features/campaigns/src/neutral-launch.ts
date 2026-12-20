import { z } from "zod";
import { idSchema, neutralCampaignLaunchSchema, neutralCampaignRecordSchema as draftRecord, saveNeutralCampaignSchema as saveDraft } from "@open-marketing/contracts";
import { campaignAdsSchema, campaignDailySpendCapSchema, campaignImageIds, campaignRevisionSchema } from "@open-marketing/campaign-wire";

const launchFields = neutralCampaignLaunchSchema.out;
/** Reuse the launch boundary's 64 KiB JSON check, not its completeness requirements. */
export const localPlan = z.pipe(neutralCampaignLaunchSchema.in, launchFields.omit({ ads: true, creativeDigest: true, targets: true }).extend({
  ads: campaignAdsSchema.describe("Ads and their local assets and copy."), creativeDigest: launchFields.shape.creativeDigest.optional().describe("Current digest of the selected images, required when images are provided."),
  targets: z.union([launchFields.shape.targets, z.tuple([])]).describe("Ad account selections. A local paused plan may have no targets."),
}).refine(plan => !!plan.creativeDigest || campaignImageIds(plan).length === 0, "Images require a creative digest"));
export const saveCampaignLocallySchema = z.union([localPlan.refine(plan => plan.targets.length > 0, "Choose an ad account"),
  z.strictObject({ state: z.literal("paused").describe("Save this plan as paused locally."), campaign: localPlan.describe("Full local campaign plan."), dailySpendCap: campaignDailySpendCapSchema.optional().describe("Optional daily spend cap for the local paused plan.") })]);
const localFields = { campaign: localPlan, localState: z.literal("paused").optional(), dailySpendCap: campaignDailySpendCapSchema.optional() };
export const storedLocalCampaignSchema = draftRecord.extend({ ...localFields, cancelledDeployment: idSchema.optional(), revision: campaignRevisionSchema.optional() });
export const saveLocalCampaignRecordSchema = saveDraft.extend(localFields)
  .refine(input => input.localState === "paused" || (input.campaign.targets.length > 0 && !input.dailySpendCap));
export type LocalCampaignPlan = z.infer<typeof localPlan>;
export type NeutralCampaignRecord = z.infer<typeof storedLocalCampaignSchema>;
export type SaveLocalCampaign = z.infer<typeof saveLocalCampaignRecordSchema>;

/** The vendor-facing v2 schema and its legacy round-trip remain unchanged. */
export { neutralCampaignLaunchSchema, neutralCampaignRecordSchema, saveNeutralCampaignSchema } from "@open-marketing/contracts";
export type { NeutralCampaignLaunch } from "@open-marketing/contracts";
