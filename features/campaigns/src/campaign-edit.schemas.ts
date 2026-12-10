import { callContextSchema } from "@open-marketing/contracts";
import { campaignDailySpendCapSchema, campaignRefSchema } from "@open-marketing/campaign-wire";
import { localPlan } from "./neutral-launch.js";

export const deleteNeutralSchema = campaignRefSchema.extend({ context: callContextSchema });
export const updateNeutralSchema = deleteNeutralSchema.extend({ campaign: localPlan, dailySpendCap: campaignDailySpendCapSchema.nullish() });
