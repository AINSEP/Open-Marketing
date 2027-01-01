import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import type { CallContext } from '@open-marketing/contracts';
import { ALERT_EVALUATION_INTERVAL_MS, enqueueAlertEvaluation } from '../src/alerts/index.js';
import { bindServerDatabase } from '../src/composition/database.js';
import { createFormWorkers } from '../src/composition/workers.js';

const now = Date.parse('2026-10-03T12:00:00Z');
const context: CallContext = {
    scope: { ownerId: 'owner', workspaceId: 'workspace' },
    principal: { kind: 'owner', ownerId: 'owner' },
    correlationId: 'alerts-recurrence', traceId: 'alerts-trace', runId: 'alerts-run',
};

function fixture(required: { native: Database.Database }) {
    const { native } = required;
    native.exec(readFileSync(new URL('../../../features/jobs/migrations/0001_jobs.sql', import.meta.url), 'utf8'));
    native.exec(readFileSync(new URL('../migrations/0006_alerts.sql', import.meta.url), 'utf8'));
    let instant = now;
    let sequence = 0;
    const observer = { observe() {} };
    const { unit } = bindServerDatabase({ native, context, observer });
    const clock = { now: () => instant };
    const ids = { next: () => 'recurrence-' + String(++sequence).padStart(4, '0') };
    return { context, unit, clock, ids, observer, advance(input: { to: number }) { instant = input.to; } };
}

it.each([
    { intervalMs: 60_000, slot: Math.floor(now / 60_000) },
    { intervalMs: 2 ** 52, slot: 2 },
    { intervalMs: 900_000.5, slot: 2 },
    { intervalMs: Number.MAX_SAFE_INTEGER + 1, slot: 0 },
])('rejects interval $intervalMs for slot $slot without inserting a job', async ({ intervalMs, slot }) => {
    const native = new Database(':memory:');
    try {
        const input = fixture({ native });
        const result = await enqueueAlertEvaluation({ ...input, intervalMs, slot });
        expect({ result, rows: native.prepare('SELECT available_at FROM job').all() }).toMatchObject({
            result: { ok: false, error: { code: 'invalid_input', message: expect.stringMatching(/interval/i) } },
            rows: [],
        });
    } finally { native.close(); }
});

it.each([undefined, 30 * 86_400_000])('keeps cadence %s through worker succession', async intervalMs => {
    const native = new Database(':memory:');
    const input = fixture({ native });
    const cadence = intervalMs ?? ALERT_EVALUATION_INTERVAL_MS;
    const slot = Math.floor(now / cadence);
    const worker = createFormWorkers({
        ...input,
        forms: { async accept() { throw new Error('Unexpected forms job'); } },
        alerts: { intervalMs, async sources() { return { ok: true, value: { pendingCards: [], statuses: [], pacing: [] } }; } },
        schedule() { throw new Error('Unexpected worker scheduling'); },
    });
    const pending = native.prepare("SELECT available_at, json_extract(payload, '$.payload.slot') AS slot FROM job WHERE state='pending'");
    try {
        expect(await enqueueAlertEvaluation({ ...input, intervalMs, slot })).toEqual({ ok: true, value: undefined });
        for (const dueSlot of [slot, slot + 1, slot + 2]) {
            expect(pending.all()).toEqual([{ available_at: dueSlot * cadence, slot: dueSlot }]);
            input.advance({ to: Math.max(now, dueSlot * cadence) });
            expect(await worker.processOne()).toMatchObject({ kind: 'completed', state: 'succeeded' });
        }
        expect(pending.all()).toEqual([{ available_at: (slot + 3) * cadence, slot: slot + 3 }]);
    } finally { await worker.stop({}); native.close(); }
});

it.each([false, true])('reads alert evidence once in the current slot after downtime (boot seed: %s)', async bootSeed => {
    const native = new Database(':memory:');
    const input = fixture({ native });
    const cadence = ALERT_EVALUATION_INTERVAL_MS;
    const slot = Math.floor(now / cadence);
    let reads = 0;
    const worker = createFormWorkers({ ...input,
        forms: { async accept() { throw new Error('Unexpected forms job'); } },
        alerts: { async sources() { reads++; return { ok: true, value: { pendingCards: [], statuses: [], pacing: [] } }; } },
        schedule() { throw new Error('Unexpected worker scheduling'); },
    });
    try {
        expect(await enqueueAlertEvaluation({ ...input, slot })).toMatchObject({ ok: true });
        const current = slot + 3;
        input.advance({ to: current * cadence });
        if (bootSeed) expect(await enqueueAlertEvaluation({ ...input, slot: current })).toMatchObject({ ok: true });
        await worker.processOne();
        await worker.processOne();
        expect(reads).toBe(1);
        expect(native.prepare("SELECT available_at FROM job WHERE state='pending'").all()).toEqual([{ available_at: (current + 1) * cadence }]);
    } finally { await worker.stop({}); native.close(); }
});

it('diagnostic regression retains the worker loop cause', async () => {
    const native = new Database(':memory:');
    const input = fixture({ native });
    const observe = vi.fn();
    let tick = () => {};
    const worker = createFormWorkers({ ...input, observer: { observe },
        forms: { async accept() { throw new Error('Unexpected forms job'); } },
        schedule({ callback }) { tick = callback; return () => {}; } });
    native.close();
    try {
        worker.start({});
        tick();
        await vi.waitFor(() => expect(observe).toHaveBeenCalledWith(expect.objectContaining({
            operation: 'server.forms.worker', outcome: 'unavailable', vendorMessage: expect.any(String) })));
    } finally { await worker.stop({}); }
});
