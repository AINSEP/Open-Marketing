import { z } from "zod";
import { idSchema, neutralCampaignLaunchSchema, neutralCampaignRecordSchema as draftRecord, saveNeutralCampaignSchema as saveDraft } from "@open-marketing/contracts";
import { campaignAdsSchema, campaignDailySpendCapSchema, campaignImageIds, campaignRevisionSchema } from "@open-marketing/campaign-wire";

const launchFields = neutralCampaignLaunchSchema.out;
/** Reuse the launch boundary's 64 KiB JSON check, not its completeness requirements. */
export const localPlan = z.pipe(neutralCampaignLaunchSchema.in, launchFields.omit({ ads: true, creativeDigest: true, targets: true }).extend({
  ads: campaignAdsSchema, creativeDigest: launchFields.shape.creativeDigest.optional(),
  targets: z.union([launchFields.shape.targets, z.tuple([])]),
}).refine(plan => !!plan.creativeDigest || campaignImageIds(plan).length === 0, "Images require a creative digest"));
export const saveCampaignLocallySchema = z.union([localPlan.refine(plan => plan.targets.length > 0, "Choose an ad account"),
  z.strictObject({ state: z.literal("paused"), campaign: localPlan, dailySpendCap: campaignDailySpendCapSchema.optional() })]);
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
