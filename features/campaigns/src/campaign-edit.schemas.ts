import { z } from "zod";
import { callContextSchema, idSchema } from "@open-marketing/contracts";
import { campaignRevisionSchema, localCampaignFields, localPlan } from "./neutral-launch.js";

const localState = z.enum(["draft", "paused"]);
export const missingItem = z.enum(["image", "link", "ad account"]);
export const campaignRefSchema = z.strictObject({ campaignId: idSchema, expectedRevision: campaignRevisionSchema });
export const duplicateCampaignSchema = z.strictObject({ campaignId: idSchema, name: localCampaignFields.name.optional() });
const patch = z.strictObject({ ...localCampaignFields, dailySpendCap: localCampaignFields.dailySpendCap.nullable() }).partial()
  .refine(value => Object.keys(value).length > 0, "Change at least one setting");
export const updateCampaignSchema = campaignRefSchema.extend({ patch });
export const campaignEditReceiptSchema = z.strictObject({ campaignId: idSchema, revision: campaignRevisionSchema, localState });
export const deleteNeutralSchema = campaignRefSchema.extend({ context: callContextSchema });
export const updateNeutralSchema = deleteNeutralSchema.extend({ campaign: localPlan, dailySpendCap: localCampaignFields.dailySpendCap.nullish() });

export type CampaignRef = z.infer<typeof campaignRefSchema>;
export type CampaignUpdate = z.infer<typeof updateCampaignSchema>;
export type CampaignDuplicate = z.infer<typeof duplicateCampaignSchema>;
export type CampaignEditReceipt = z.infer<typeof campaignEditReceiptSchema>;

export const campaignSummarySchema = z.strictObject({
  id: idSchema, title: z.string().max(200), detail: z.string().max(1024), status: z.string().max(100),
  deploymentOperationId: idSchema.optional(), channelIds: idSchema.array().max(4).optional(),
  dailySpendCap: localCampaignFields.dailySpendCap.nullable().optional(), schedule: localCampaignFields.schedule.optional(),
  objective: localCampaignFields.objective.optional(),
});
export const campaignDetailSchema = campaignSummarySchema.extend({
  revision: campaignRevisionSchema.optional(), missing: missingItem.array().max(3).optional(),
  countries: z.string().regex(/^[A-Z]{2}$/).array().max(20).optional(), ads: localCampaignFields.ads.optional(),
  targetAccountIds: idSchema.array().max(4).optional(), localState: localState.optional(),
});
export type CampaignDetail = z.infer<typeof campaignDetailSchema>;
