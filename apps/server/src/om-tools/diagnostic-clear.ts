/** Jini's `observability_clear_trace` as an OM tool. It deletes data, so it takes the exact approval card. */
import { buildObservabilityRegistrations } from '@jini-ai/observability/tool-registrations';
import { z } from 'zod';
import { localFailure } from '../composition/local-auth.js';
import type { ObservabilityService } from '../observability/service.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { serviceDefinition, workspaceItemReview } from './service-definition.js';

const input = z.strictObject({ beforeIso: z.iso.datetime().optional().describe('Delete only what is from before this time (ISO-8601). Omit to delete everything.') });
const removed = z.object({ removed: z.number().int().nonnegative() });

export function diagnosticClearDefinitions({ clear }: { clear: ObservabilityService['clear'] }): OmToolDefinition[] {
    return [{ ...serviceDefinition({ name: 'om_observability_clear_trace', capability: `Delete the recorded performance data, errors, crashes and saved usage events on this computer.
Use when: The user asks to clear or reset the Diagnostics page's data, or to start measuring afresh.
Don't use when: You only want to read recent timings — use om_observability_summary instead.
Arguments: beforeIso is optional. Without it everything recorded is deleted.
Returns: removed, the number of records deleted.
Side effects: Permanently deletes recorded data; it cannot be undone. Recording carries on and the current app launch is kept.
Fails when: The person declines the card (cancelled), or no local records are kept (unavailable)`, policy: 'destructive', effects: ['destructive'], schema: input, outputSchema: removed,
        prepareReview: async ({ value }) => workspaceItemReview({ title: 'Delete recorded diagnostics permanently?',
            name: value.beforeIso ? 'Records from before ' + value.beforeIso : 'All recorded data', kind: 'Performance data, errors and usage events' }),
        invoke: async ({ context, value, signal }) => {
            if (!clear) return localFailure({ message: 'Local records unavailable' });
            const [registration] = buildObservabilityRegistrations({ workspaceId: context.scope.workspaceId, clearTrace: clear,
                // OM's dispatcher has already checked authority and the approval card.
                authorize: async () => ({ allowed: true, reason: 'approved by Open Marketing' }) })
                .filter(tool => tool.descriptor.id === 'observability_clear_trace');
            const result = await registration!.handler({ executionId: context.correlationId, principal: { id: context.scope.ownerId },
                run: { id: context.runId ?? context.correlationId }, input: value, signal: signal ?? new AbortController().signal });
            return { ok: true, value: result };
        } }),
    search: { keywords: ['clear diagnostics', 'delete performance data', 'reset errors', 'clear crashes'],
        queries: ['Clear the diagnostics data.', 'Delete the recorded errors and timings.'] } }];
}
