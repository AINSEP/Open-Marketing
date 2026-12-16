import { z } from "zod";
import { idSchema, moneySchema, neutralCampaignLaunchSchema } from "@open-marketing/contracts";

/** Pure campaign DTOs shared by the feature, Studio and the CLI. Deployment keeps its own strict schema. */
const launchFields = neutralCampaignLaunchSchema.out;
const localAd = z.strictObject({ creativeId: idSchema.optional(), destinationUrl: z.url({ protocol: /^https?$/ }).max(2048).optional() })
  .refine(ad => !!(ad.creativeId || ad.destinationUrl), "Add an image or a link");
export const campaignImageIds = ({ ads }: { ads: readonly z.infer<typeof localAd>[] }) => ads.flatMap(ad => ad.creativeId ? [ad.creativeId] : []);
export const campaignAdsSchema = localAd.array().max(20).refine(ads => {
  const ids = campaignImageIds({ ads });
  return new Set(ids).size === ids.length;
}, "Image IDs must be unique");

export const campaignRevisionSchema = z.int().nonnegative();
export const campaignDailySpendCapSchema = moneySchema.refine(value => value.minorUnits > 0);
const localCampaignFields = { ...launchFields.pick({ name: true, objective: true, schedule: true }).shape,
  ads: campaignAdsSchema, dailySpendCap: campaignDailySpendCapSchema };
const localState = z.enum(["draft", "paused"]);
export const campaignMissingItemSchema = z.enum(["image", "link", "ad account"]);
export const campaignRefSchema = z.strictObject({ campaignId: idSchema, expectedRevision: campaignRevisionSchema });
export const duplicateCampaignSchema = z.strictObject({ campaignId: idSchema, name: localCampaignFields.name.optional() });
const patch = z.strictObject({ ...localCampaignFields, dailySpendCap: localCampaignFields.dailySpendCap.nullable() }).partial()
  .refine(value => Object.keys(value).length > 0, "Change at least one setting");
export const updateCampaignSchema = campaignRefSchema.extend({ patch });
export const campaignEditReceiptSchema = z.strictObject({ campaignId: idSchema, revision: campaignRevisionSchema, localState });
export const pauseCampaignSchema = z.strictObject({ campaignId: idSchema, deploymentOperationId: idSchema });
export const campaignPauseReceiptSchema = z.strictObject({ campaignId: idSchema, operationId: idSchema,
  status: z.enum(["paused", "unknown"]), configured: z.enum(["active", "paused", "other"]) });

export type CampaignRef = z.infer<typeof campaignRefSchema>;
export type CampaignUpdate = z.infer<typeof updateCampaignSchema>;
export type CampaignDuplicate = z.infer<typeof duplicateCampaignSchema>;
export type CampaignEditReceipt = z.infer<typeof campaignEditReceiptSchema>;
export type CampaignPause = z.infer<typeof pauseCampaignSchema>;
export type CampaignPauseReceipt = z.infer<typeof campaignPauseReceiptSchema>;

export const campaignSummarySchema = z.strictObject({
  id: idSchema, title: z.string().max(200), detail: z.string().max(1024), status: z.string().max(100),
  deploymentOperationId: idSchema.optional(), channelIds: idSchema.array().max(4).optional(),
  dailySpendCap: localCampaignFields.dailySpendCap.nullable().optional(), schedule: localCampaignFields.schedule.optional(),
  objective: localCampaignFields.objective.optional(),
});
export const campaignDetailSchema = campaignSummarySchema.extend({
  revision: campaignRevisionSchema.optional(), missing: campaignMissingItemSchema.array().max(3).optional(),
  countries: z.string().regex(/^[A-Z]{2}$/).array().max(20).optional(), ads: localCampaignFields.ads.optional(),
  targetAccountIds: idSchema.array().max(4).optional(), localState: localState.optional(),
});
export type CampaignDetail = z.infer<typeof campaignDetailSchema>;
