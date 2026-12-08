import { campaignKeySchema, idSchema } from "@open-marketing/contracts";
import { z } from "zod";

/** Selection is not proof. A campaign touch never verifies an individual ad. */
export const leadEvidenceSelection = z.discriminatedUnion("grain", [
  z.strictObject({ grain: z.literal("campaign"), campaign: campaignKeySchema }),
  z.strictObject({ grain: z.literal("ad"), campaign: campaignKeySchema, adId: idSchema }),
]);
