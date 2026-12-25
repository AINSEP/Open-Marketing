import { z } from "zod";
import { campaignMissingItemSchema, adCopySchema, idSchema, moneySchema, neutralCampaignLaunchSchema } from "@open-marketing/contracts";

/** Pure campaign DTOs shared by the feature, Studio and the CLI. Deployment keeps its own strict schema. */
const launchFields = neutralCampaignLaunchSchema.out;
const localAd = z.strictObject({ creativeId: idSchema.optional().describe("Owned Media asset ID for the ad image."), destinationUrl: z.url({ protocol: /^https?$/ }).max(2048).optional().describe("Landing page URL for the ad."), ...adCopySchema.shape })
  .refine(ad => !!(ad.creativeId || ad.destinationUrl), "Add an image or a link");
export const campaignImageIds = ({ ads }: { ads: readonly z.infer<typeof localAd>[] }) => ads.flatMap(ad => ad.creativeId ? [ad.creativeId] : []);
export const campaignAdsSchema = localAd.array().max(20).refine(ads => {
  const ids = campaignImageIds({ ads });
  return new Set(ids).size === ids.length;
}, "Image IDs must be unique");

export const campaignRevisionSchema = z.int().nonnegative();
export const campaignDailySpendCapSchema = moneySchema.refine(value => value.minorUnits > 0, "Daily spend cap must be greater than zero");
/** Display only: no pause, budget or approval rule reads the target. */
export const campaignTargetCostPerLeadSchema = moneySchema.refine(value => value.minorUnits > 0, "Target cost per lead must be greater than zero");
/** The offer name as saved. It stays when the brand kit later drops that offer. */
export const campaignOfferSchema = z.string().trim().min(1).max(2_000);
const planExtras = {
  targetCostPerLead: campaignTargetCostPerLeadSchema.describe("Target cost per lead for this campaign, shown beside the actual cost. It never pauses or limits spend."),
  offer: campaignOfferSchema.describe("Name of the brand kit offer this campaign promotes."),
};
const localCampaignFields = { ...launchFields.pick({ name: true, objective: true, schedule: true }).shape,
  ads: campaignAdsSchema.describe("Complete list of ads when replacing campaign creative."), dailySpendCap: campaignDailySpendCapSchema.describe("Daily spend cap of the local paused campaign.") };
const localState = z.enum(["draft", "paused"]);
export { campaignMissingItemSchema };
export const campaignRefSchema = z.strictObject({ campaignId: idSchema.describe("Saved local campaign ID."), expectedRevision: campaignRevisionSchema.describe("Revision from the latest campaign detail, or 0 if absent.") });
export const duplicateCampaignSchema = z.strictObject({ campaignId: idSchema.describe("ID of the campaign to copy."), name: localCampaignFields.name.optional().describe("Name for the copy. Omit to derive it from the source name.") });
const patch = z.strictObject({ ...localCampaignFields, dailySpendCap: localCampaignFields.dailySpendCap.nullable().describe("New daily cap for a paused plan, or null to clear it."),
  targetCostPerLead: planExtras.targetCostPerLead.nullable().describe("New target cost per lead, or null to clear it. Omit to keep it."),
  offer: planExtras.offer.nullable().describe("New offer name, or null to clear it. Omit to keep it.") }).partial()
  .refine(value => Object.values(value).some(setting => setting !== undefined), "Change at least one setting")
  .refine(value => Object.values(value).every(setting => setting !== undefined), "Omit unchanged settings instead of passing undefined")
  .describe("Campaign settings to replace.");
export const updateCampaignSchema = campaignRefSchema.extend({ patch });
export const campaignEditReceiptSchema = z.strictObject({ campaignId: idSchema, revision: campaignRevisionSchema, localState });

export type CampaignRef = z.infer<typeof campaignRefSchema>;
export type CampaignUpdate = z.infer<typeof updateCampaignSchema>;
export type CampaignDuplicate = z.infer<typeof duplicateCampaignSchema>;
export type CampaignEditReceipt = z.infer<typeof campaignEditReceiptSchema>;

export const campaignSummarySchema = z.strictObject({
  id: idSchema, title: z.string().max(256), detail: z.string().max(1024), status: z.string().max(100),
  deploymentOperationId: idSchema.optional(), channelIds: idSchema.array().max(4).optional(),
  dailySpendCap: localCampaignFields.dailySpendCap.nullable().optional(), schedule: localCampaignFields.schedule.optional(),
  objective: localCampaignFields.objective.optional(),
  thumbnailId: idSchema.optional(), headline: adCopySchema.shape.headline,
});
export const campaignDetailSchema = campaignSummarySchema.extend({
  revision: campaignRevisionSchema.optional(), missing: campaignMissingItemSchema.array().max(3).optional(),
  countries: z.string().regex(/^[A-Z]{2}$/).array().max(20).optional(), ads: localCampaignFields.ads.optional(),
  targetAccountIds: idSchema.array().max(4).optional(), localState: localState.optional(),
  targetCostPerLead: planExtras.targetCostPerLead.optional(), offer: planExtras.offer.optional(),
  /** Ids the ad platform returned for this campaign; used to find its saved results. */
  vendorReferences: z.string().max(1024).array().max(8).optional(),
});
export type CampaignDetail = z.infer<typeof campaignDetailSchema>;
