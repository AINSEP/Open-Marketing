import { z } from "zod";
import { moneySchema, idSchema, neutralCampaignLaunchSchema, neutralCampaignRecordSchema as draftRecord, saveNeutralCampaignSchema as saveDraft } from "@open-marketing/contracts";

/** Local planning can leave destinations unselected. The deployment boundary still
 * parses the shared launch schema, which does require a destination. */
const launchFields = neutralCampaignLaunchSchema.out;
const localPlan = z.pipe(neutralCampaignLaunchSchema.in, launchFields.safeExtend({
  targets: z.union([launchFields.shape.targets, z.tuple([])]),
}));
const requestedCap = moneySchema.refine(value => value.minorUnits > 0);
export const saveCampaignLocallySchema = z.union([saveDraft.shape.campaign,
  z.strictObject({ state: z.literal("paused"), campaign: localPlan, dailySpendCap: requestedCap.optional() })]);
const localFields = { campaign: localPlan, localState: z.literal("paused").optional(), dailySpendCap: requestedCap.optional() };
export const storedLocalCampaignSchema = draftRecord.extend({ ...localFields, cancelledDeployment: idSchema.optional() });
export const saveLocalCampaignRecordSchema = saveDraft.extend(localFields)
  .refine(input => input.localState === "paused" || (input.campaign.targets.length > 0 && !input.dailySpendCap));
export type LocalCampaignPlan = z.infer<typeof localPlan>;
export type NeutralCampaignRecord = z.infer<typeof storedLocalCampaignSchema>;
export type SaveLocalCampaign = z.infer<typeof saveLocalCampaignRecordSchema>;

/** The vendor-facing v2 schema and its legacy round-trip remain unchanged. */
export { neutralCampaignLaunchSchema, neutralCampaignRecordSchema, saveNeutralCampaignSchema } from "@open-marketing/contracts";
export type { NeutralCampaignLaunch } from "@open-marketing/contracts";
