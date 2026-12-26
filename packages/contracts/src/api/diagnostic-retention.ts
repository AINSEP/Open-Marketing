import { z } from 'zod';

export const diagnosticRetentionPath = '/api/storage/diagnostic-retention';
export const retentionTableSchema = z.enum(['job', 'job_attempt', 'server_tool_operations',
    'om_assistant_runs', 'jini_event_log_runs', 'jini_event_log_entries']);
export const storageTableSchema = z.enum([...retentionTableSchema.options, 'audit_entry', 'ai_chats', 'ai_chat_messages',
    'om_chat_turns', 'om_chat_turn_events', 'assistant_run_attempts', 'om_retired_job', 'om_retired_run', 'om_retired_tool_operation']);
const byteCount = z.number().int().nonnegative();
export const recordStorageViewSchema = z.strictObject({
    databaseBytes: byteCount,
    reusableBytes: byteCount,
    tables: z.array(z.strictObject({ name: storageTableSchema, bytes: byteCount })).nullable(),
    recordsBytes: byteCount.nullable(),
    protectedTablesOverLimit: z.array(retentionTableSchema),
    protectedTotalOverLimit: z.boolean(),
});
export type RetentionTable = z.infer<typeof retentionTableSchema>;
export type RecordStorageView = z.infer<typeof recordStorageViewSchema>;
export const defaultRecordTableLimitMb = 50;
export const defaultRecordTotalLimitMb = 250;
export const diagnosticRetentionSettingsSchema = z.strictObject({
    failureNotices: z.boolean().optional().describe('Whether to show local notices when failures rise. Defaults to on.'),
    recordsEnabled: z.boolean().optional().describe('Whether to remove finished internal records each day after approval. Defaults to on.'),
    recordTableLimitMb: z.number().int().min(1).max(1000000).optional().describe('Size limit in MB for each internal cleanup table. Defaults to 50 MB.'),
    recordTotalLimitMb: z.number().int().min(1).max(1000000).optional().describe('Combined size limit in MB for the internal cleanup tables. Defaults to 250 MB.'),
    recordsDays: z.number().int().min(1).max(3650).optional().describe('Days to keep finished internal records. Defaults to 60.'),
    enabled: z.boolean().describe('Whether to clear older disposable local data.'),
    days: z.number().int().min(1).max(3650).describe('Age in days after which disposable local data can be removed.'),
});
export const diagnosticRetentionViewSchema = diagnosticRetentionSettingsSchema.extend({
    traceRestartRequired: z.boolean(),
    recordStorage: recordStorageViewSchema.optional(),
    recordsApproval: z.enum(['unreviewed', 'pending', 'approved', 'declined']).optional(),
});
export type DiagnosticRetentionSettings = z.infer<typeof diagnosticRetentionSettingsSchema>;
export type DiagnosticRetentionView = z.infer<typeof diagnosticRetentionViewSchema>;
