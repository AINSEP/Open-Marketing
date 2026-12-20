import { z } from "zod";

/** A local declaration is not purpose-specific permission to send or share. */
export const declaredLeadConsentSchema = z.enum(["unknown", "not_granted", "reported_granted"]);
const leadLabel = z.string().trim().min(1).max(160);
export const manualLeadProfileSchema = z.strictObject({
  name: leadLabel.describe('Person’s name as provided.'), source: leadLabel.describe('Where this enquiry came from.'), consent: declaredLeadConsentSchema.describe('Reported consent for this record. It does not grant sending authority.'),
});
export const manualLeadAddSchema = manualLeadProfileSchema.extend({
  email: z.email().trim().max(320).optional().describe('Contact’s email address. Provide email or international phone.'),
  phone: z.string().trim().min(4).max(128).regex(/^\+/).optional().describe('International number beginning with +. Provide phone or email.'),
}).refine(value => value.email !== undefined || value.phone !== undefined, "Enter an email or an international phone number.");
export type ManualLeadAdd = z.infer<typeof manualLeadAddSchema>;
