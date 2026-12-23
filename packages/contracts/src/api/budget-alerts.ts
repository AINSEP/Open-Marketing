import { z } from "zod";

/** The notification link is a secret: callers only ever learn whether one is saved. */
export const budgetAlertSettingsSchema = z.strictObject({ pauseOnAlert: z.boolean(), linkConfigured: z.boolean() });
export type BudgetAlertSettings = z.infer<typeof budgetAlertSettingsSchema>;
export const budgetAlertSwitchSchema = z.strictObject({
  pauseOnAlert: z.boolean().describe("True pauses a campaign that has spent past its budget; false only records an alert."),
});
/** Settings form input for the link; null removes it. */
export const budgetAlertLinkSchema = z.strictObject({ notificationLink: z.string().trim().min(1).max(2048).nullable() });
export type BudgetAlertLink = z.infer<typeof budgetAlertLinkSchema>;
