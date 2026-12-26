import { z } from 'zod';

export const diagnosticRetentionPath = '/api/storage/diagnostic-retention';
export const diagnosticRetentionSettingsSchema = z.strictObject({
    enabled: z.boolean().describe('Whether to clear older disposable local data.'),
    days: z.number().int().min(1).max(3650).describe('Age in days after which disposable local data can be removed.'),
});
export const diagnosticRetentionViewSchema = diagnosticRetentionSettingsSchema.extend({
    traceRestartRequired: z.boolean(),
});
export type DiagnosticRetentionSettings = z.infer<typeof diagnosticRetentionSettingsSchema>;
export type DiagnosticRetentionView = z.infer<typeof diagnosticRetentionViewSchema>;
