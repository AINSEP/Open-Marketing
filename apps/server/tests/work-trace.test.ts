import type { CallContext, Outcome } from '@open-marketing/contracts';
import { expect, it } from 'vitest';
import { createWorkTrace, traceStep } from '../src/composition/work-trace.js';
import { openRecorder } from './recorder.fixture.js';

const context: CallContext = { scope: { ownerId: 'fixture-owner', workspaceId: 'fixture-workspace' },
    principal: { kind: 'owner', ownerId: 'fixture-owner' }, correlationId: 'fixture-correlation', traceId: 'fixture-trace' };

it('times a wait before a tool runs under its fixed label, and how it ended', async () => {
    const recorder = await openRecorder();
    try {
        const trace = createWorkTrace({ tracker: recorder.observability.tracker, scope: () => undefined });
        const step = (result: Outcome<number>) => traceStep({ trace, context, label: 'tool.catalog.connectors', run: async () => result });
        expect(await step({ ok: true, value: 1 })).toEqual({ ok: true, value: 1 });
        expect(await step({ ok: false, error: { code: 'forbidden', message: 'private', retryable: false } })).toMatchObject({ ok: false });
        const thrown = new TypeError('private');
        await expect(traceStep({ trace, context, label: 'tool.catalog.connectors', run: async () => { throw thrown; } })).rejects.toBe(thrown);
        const attributes = { 'om.label': 'tool.catalog.connectors', 'http.route': 'tool.catalog.connectors' };
        const rows = await recorder.spans({ name: 'server.tool.step' });
        expect(rows.map(row => [row.outcome, row.failed, row.attributes])).toEqual([['completed', 0, attributes], ['forbidden', 1, attributes], ['error', 1, attributes]]);
        expect(JSON.stringify(rows)).not.toContain('private');
    } finally { await recorder.close({}); }
});

it('runs the work without recording when there is no trace', async () => {
    await expect(traceStep({ context, label: 'tool.run.preflight', run: async () => ({ ok: true as const, value: 2 }) }))
        .resolves.toEqual({ ok: true, value: 2 });
});
