import { diagnosticRetentionSettingsSchema, diagnosticRetentionViewSchema } from '@open-marketing/contracts';
import { z } from 'zod';
import { diagnosticRetentionDrops, type DiagnosticRetention } from '../composition/diagnostic-retention.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { serviceDefinition } from './service-definition.js';

export function diagnosticRetentionDefinitions({ retention }: { retention?: DiagnosticRetention }) {
    if (!retention) return [];
    return [
        { ...serviceDefinition({ name: 'om_diagnostic_retention_get', capability: `Read cleanup settings and current local database sizes.
Use when: The owner asks whether local cleanup is enabled or how long diagnostics and caches are kept.
Don't use when: The owner wants to change the policy — use om_diagnostic_retention_set.
Arguments: None.
Returns: Diagnostic and internal record retention settings, first cleanup approval status, database and table sizes in bytes, and any limits that protected records exceed. Also shows failure notice settings and whether the trace store requires restart.
Side effects: None; read-only.
Fails when: The local cleanup setting cannot be read (unavailable)`, policy: 'read', schema: z.strictObject({}),
            outputSchema: diagnosticRetentionViewSchema, invoke: () => retention.read() }),
            search: { keywords: ['local cleanup', 'diagnostic retention', 'days'], queries: ['How long are local logs kept?', 'Is automatic cleanup enabled?'] } },
        { ...serviceDefinition({ name: 'om_diagnostic_retention_set', capability: `Change when diagnostics and finished internal records are cleared.
Use when: The owner asks to enable or disable local cleanup or change its retention age.
Don't use when: The owner only wants the current policy — use om_diagnostic_retention_get.
Arguments: Supply enabled and days. Use failureNotices to change whether a local notice appears when failures rise. Use recordsEnabled and recordsDays to change daily internal record cleanup. Use recordTableLimitMb and recordTotalLimitMb to change the per-table and combined limits in MB. The first deletion needs its own approval. Read the current setting first to preserve a field the owner did not ask to change.
Returns: Saved settings and whether the trace store requires restart.
Side effects: Saves the age policy for later cleanup. A policy that can delete data sooner requires approval. Browser caches are checked at desktop startup, and the trace store adopts new settings on server restart.
Fails when: The age is invalid (invalid_input) or the policy cannot be saved (unavailable)`,
            policy: 'write', sideEffects: 'local-preference', delegatedOwnerApproval: true,
            schema: diagnosticRetentionSettingsSchema, outputSchema: diagnosticRetentionViewSchema, invoke: ({ value, reviewedArguments }) => retention.set({ settings: value, ...(!reviewedArguments && { preserveRetention: true }) }) }),
            ownerAssistantWrite: async ({ input }) => {
                const previous = await retention.read();
                return previous.ok && !diagnosticRetentionDrops({ previous: previous.value, next: diagnosticRetentionSettingsSchema.parse(input) });
            },
            exactApproval: true as const,
            search: { keywords: ['change local cleanup', 'prune logs', 'disable cleanup'], queries: ['Keep local diagnostics for 90 days.', 'Turn local cleanup off.'] } },
    ] satisfies OmToolDefinition[];
}
