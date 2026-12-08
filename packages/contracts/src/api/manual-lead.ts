import { z } from "zod";

/** A local declaration is not purpose-specific permission to send or share. */
export const declaredLeadConsentSchema = z.enum(["unknown", "not_granted", "reported_granted"]);
const leadLabel = z.string().trim().min(1).max(160);
export const manualLeadProfileSchema = z.strictObject({
  name: leadLabel, source: leadLabel, consent: declaredLeadConsentSchema,
});
export const manualLeadAddSchema = manualLeadProfileSchema.extend({
  email: z.email().trim().max(320).optional(),
  phone: z.string().trim().regex(/^\+[1-9][0-9]{7,14}$/).optional(),
}).refine(value => value.email !== undefined || value.phone !== undefined, "Enter an email or an international phone number.");
export type ManualLeadAdd = z.infer<typeof manualLeadAddSchema>;
