import { createNoopTracker } from '@jini-ai/observability';
import type { Tracker } from '@jini-ai/core/contracts/site/diagnostics-observability';
import type { CallContext } from '@open-marketing/contracts';
import { expect, it } from 'vitest';
import { createWorkTrace, traceStep } from '../src/composition/work-trace.js';

const context: CallContext = { scope: { ownerId: 'fixture-owner', workspaceId: 'fixture-workspace' },
    principal: { kind: 'owner', ownerId: 'fixture-owner' }, correlationId: 'fixture-correlation', traceId: 'fixture-trace' };

it('times a wait before a tool runs under its fixed label', async () => {
    const records: { name: string; options: unknown; outcome?: unknown }[] = [];
    const tracker: Tracker = { ...createNoopTracker({}), async trace({ name, run }, options) {
        const record: typeof records[number] = { name, options };
        records.push(record);
        return run({ setOutcome(outcome) { record.outcome = outcome; } });
    } };
    const trace = createWorkTrace({ tracker, scope: () => undefined });
    const result = await traceStep({ trace, context, label: 'tool.catalog.connectors', run: async () => ({ ok: true as const, value: 1 }) });
    expect(result).toEqual({ ok: true, value: 1 });
    expect(records).toEqual([{ name: 'server.tool.step', options: { attributes: { 'om.label': 'tool.catalog.connectors', 'http.route': 'tool.catalog.connectors' } },
        outcome: { outcome: 'completed', failed: false } }]);
});

it('runs the work without recording when there is no trace', async () => {
    await expect(traceStep({ context, label: 'tool.run.preflight', run: async () => ({ ok: true as const, value: 2 }) }))
        .resolves.toEqual({ ok: true, value: 2 });
});
