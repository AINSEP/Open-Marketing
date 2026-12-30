import { databaseBackupSettingsSchema, databaseBackupViewSchema } from '@open-marketing/contracts';
import { z } from 'zod';
import { backupRetentionDrops, type DatabaseBackup } from '../composition/database-backup.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { serviceDefinition } from './service-definition.js';

export function databaseBackupDefinitions({ backup }: { backup?: DatabaseBackup }) {
    if (!backup) return [];
    return [
        { ...serviceDefinition({ name: 'om_database_backup_get', capability: `Read daily local database backup settings and status.
Use when: The owner asks whether backups are enabled, how many are kept, or whether the latest one was skipped.
Don't use when: The owner asks to change the settings — use om_database_backup_set.
Arguments: None.
Returns: enabled, keep, status and the last backup day in UTC.
Side effects: None; read-only.
Fails when: The local backup settings cannot be read (unavailable)`, policy: 'read', schema: z.strictObject({}),
            outputSchema: databaseBackupViewSchema, invoke: () => backup.read() }),
            search: { keywords: ['daily backup', 'database copy', 'backup status'], queries: ['Did my local backup run?', 'How many backups are kept?'] } },
        { ...serviceDefinition({ name: 'om_database_backup_set', capability: `Change daily backups of the local database.
Use when: The owner asks to turn daily backups on or off or change how many copies are kept.
Don't use when: You only need to check the current policy — use om_database_backup_get.
Arguments: Supply enabled and keep. Read the current settings first to preserve a field the owner did not ask to change.
Returns: The saved settings and current backup status.
Side effects: Saves the policy used by the next scheduled pass. A policy that can remove more copies requires approval.
Fails when: The copy count is invalid (invalid_input) or the policy cannot be saved (unavailable)`,
            policy: 'write', sideEffects: 'local-preference', delegatedOwnerApproval: true,
            schema: databaseBackupSettingsSchema, outputSchema: databaseBackupViewSchema, invoke: ({ value, reviewedArguments }) => reviewedArguments ? backup.set(value) : backup.set(value, { preserveRetention: true }) }),
            ownerAssistantWrite: async ({ input }) => {
                const previous = await backup.read();
                return previous.ok && !backupRetentionDrops({ previous: previous.value, next: databaseBackupSettingsSchema.parse(input) });
            },
            exactApproval: true as const,
            search: { keywords: ['change backups', 'disable daily backup', 'backup retention'], queries: ['Keep five daily backups.', 'Turn daily database backups off.'] } },
    ] satisfies OmToolDefinition[];
}
