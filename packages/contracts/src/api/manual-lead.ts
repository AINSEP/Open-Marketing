import { z } from "zod";

/** A local declaration is not purpose-specific permission to send or share. */
export const declaredLeadConsentSchema = z.enum(["unknown", "not_granted", "reported_granted"]);
const leadLabel = z.string().trim().min(1).max(160);
export const manualLeadProfileSchema = z.strictObject({
  name: leadLabel.describe('Person’s name as provided.'), source: leadLabel.describe('Where this enquiry came from.'), consent: declaredLeadConsentSchema.describe('Reported consent for this record. It does not grant sending authority.'),
});
export const manualLeadAddSchema = manualLeadProfileSchema.extend({
  email: z.string().trim().email().max(320).optional().describe('Contact’s email address. Provide email or phone.'),
  phone: z.string().trim().min(4).max(128).optional().describe('National or international number. Provide phone or email.'),
  kind: z.enum(['manual', 'call', 'booking']).optional().describe('Use call for a phone enquiry or booking for a booking enquiry. Defaults to manual.'),
  enquiredAt: z.iso.datetime({ offset: true }).optional()
    .describe('When the call or booking happened, with its time zone, for example 2026-05-04T14:30:00+02:00. Only for call or booking. Defaults to now.'),
}).refine(value => value.email !== undefined || value.phone !== undefined, "Enter an email or a phone number.")
  .refine(value => value.enquiredAt === undefined || value.kind === 'call' || value.kind === 'booking', { message: "An enquiry time needs a call or a booking.", path: ['enquiredAt'] });
export type ManualLeadAdd = z.infer<typeof manualLeadAddSchema>;
