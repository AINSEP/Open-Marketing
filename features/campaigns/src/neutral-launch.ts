import { z } from "zod";
import { moneySchema, idSchema, neutralCampaignLaunchSchema, neutralCampaignRecordSchema as draftRecord, saveNeutralCampaignSchema as saveDraft } from "@open-marketing/contracts";

const launchFields = neutralCampaignLaunchSchema.out;
const localAd = z.strictObject({ creativeId: idSchema.optional(), destinationUrl: z.url({ protocol: /^https?$/ }).max(2048).optional() })
  .refine(ad => !!(ad.creativeId || ad.destinationUrl), "Add an image or a link");
export const imageIds = ({ ads }: { ads: readonly z.infer<typeof localAd>[] }) => ads.flatMap(ad => ad.creativeId ? [ad.creativeId] : []);
const localAds = localAd.array().max(20).refine(ads => {
  const ids = imageIds({ ads });
  return new Set(ids).size === ids.length;
}, "Image IDs must be unique");

/** Reuse the launch boundary's 64 KiB JSON check, not its completeness requirements. */
export const localPlan = z.pipe(neutralCampaignLaunchSchema.in, launchFields.omit({ ads: true, creativeDigest: true, targets: true }).extend({
  ads: localAds, creativeDigest: launchFields.shape.creativeDigest.optional(),
  targets: z.union([launchFields.shape.targets, z.tuple([])]),
}).refine(plan => !!plan.creativeDigest || imageIds(plan).length === 0, "Images require a creative digest"));
const requestedCap = moneySchema.refine(value => value.minorUnits > 0);
export const campaignRevisionSchema = z.int().nonnegative();
export const saveCampaignLocallySchema = z.union([localPlan.refine(plan => plan.targets.length > 0, "Choose an ad account"),
  z.strictObject({ state: z.literal("paused"), campaign: localPlan, dailySpendCap: requestedCap.optional() })]);
const localFields = { campaign: localPlan, localState: z.literal("paused").optional(), dailySpendCap: requestedCap.optional() };
export const storedLocalCampaignSchema = draftRecord.extend({ ...localFields, cancelledDeployment: idSchema.optional(), revision: campaignRevisionSchema.optional() });
export const saveLocalCampaignRecordSchema = saveDraft.extend(localFields)
  .refine(input => input.localState === "paused" || (input.campaign.targets.length > 0 && !input.dailySpendCap));
export const localCampaignFields = { ...launchFields.pick({ name: true, objective: true, schedule: true }).shape, ads: localAds, dailySpendCap: requestedCap };
export type LocalCampaignPlan = z.infer<typeof localPlan>;
export type NeutralCampaignRecord = z.infer<typeof storedLocalCampaignSchema>;
export type SaveLocalCampaign = z.infer<typeof saveLocalCampaignRecordSchema>;

/** The vendor-facing v2 schema and its legacy round-trip remain unchanged. */
export { neutralCampaignLaunchSchema, neutralCampaignRecordSchema, saveNeutralCampaignSchema } from "@open-marketing/contracts";
export type { NeutralCampaignLaunch } from "@open-marketing/contracts";
