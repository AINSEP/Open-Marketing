import { callContextSchema } from "@open-marketing/contracts";
import { campaignDailySpendCapSchema, campaignOfferSchema, campaignRefSchema, campaignTargetCostPerLeadSchema } from "@open-marketing/campaign-wire";
import { localPlan } from "./neutral-launch.js";

export const deleteNeutralSchema = campaignRefSchema.extend({ context: callContextSchema });
export const updateNeutralSchema = deleteNeutralSchema.extend({ campaign: localPlan, dailySpendCap: campaignDailySpendCapSchema.nullish(),
  targetCostPerLead: campaignTargetCostPerLeadSchema.nullish(), offer: campaignOfferSchema.nullish() });
/** Settings stored beside the plan: undefined keeps the saved value and null removes it. */
export const recordSettings = ["dailySpendCap", "targetCostPerLead", "offer"] as const;
