import { campaignKeySchema, idSchema } from "@open-marketing/contracts";
import { z } from "zod";

/** Selection is not proof. A campaign touch never verifies an individual ad. */
export const leadEvidenceSelection = z.discriminatedUnion("grain", [
  z.strictObject({ grain: z.literal("campaign").describe("Verify attribution at campaign level."), campaign: campaignKeySchema.describe("Campaign whose saved attribution is checked.") }),
  z.strictObject({ grain: z.literal("ad").describe("Verify the exact observed ad on the selected paid touch."), campaign: campaignKeySchema.describe("Owning campaign of the ad."), adId: idSchema.describe("Ad platform ID of the selected ad.") }),
]);
