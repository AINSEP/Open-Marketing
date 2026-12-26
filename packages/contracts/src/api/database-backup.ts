import { z } from 'zod';

export const databaseBackupPath = '/api/storage/database-backup';
export const databaseBackupSettingsSchema = z.strictObject({
    enabled: z.boolean().describe('Whether to create daily local database backups.'),
    keep: z.number().int().min(1).max(365).describe('Number of verified daily copies to keep.'),
});
export const databaseBackupViewSchema = databaseBackupSettingsSchema.extend({
    status: z.enum(['waiting', 'saved', 'low-space', 'failed']),
    lastBackupDay: z.iso.date().nullable(),
});
export type DatabaseBackupSettings = z.infer<typeof databaseBackupSettingsSchema>;
export type DatabaseBackupView = z.infer<typeof databaseBackupViewSchema>;
