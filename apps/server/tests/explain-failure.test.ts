import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { timeDatabase } from '../src/observability/database-timing.js';
import { keepError } from '../src/observability/errors.js';
import { explainFailure } from '../src/observability/reader.js';
import { openRecorder, type TestRecorder } from './recorder.fixture.js';

let recorder: TestRecorder;
let trace = '';

/** One job whose first read is busy and recovers, whose catalog falls back and whose write then fails. */
async function failingJob() {
    const { timing, tracker, port, reporter } = recorder.observability;
    const native = new Database(':memory:');
    timeDatabase({ native, sink: timing.query, reporter });
    await timing.job({ kind: 'dispatch', failed: () => true, run: async () => {
        trace = port.activeTraceIds!()!.traceId;
        await tracker.trace({ name: 'read', run: async () => {
            keepError({ port, operation: 'db.query', error: Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' }) });
            reporter.record({ operation: 'model.catalog', step: 'stale fallback', error: new Error('offline') });
        } });
        await tracker.trace({ name: 'write', run: async span => {
            expect(() => native.prepare('SELECT value_json FROM sqlite_master')).toThrow();
            span.setOutcome({ outcome: 'error', failed: true });
        } });
        return { error: { code: 'unavailable', message: 'The write failed' } };
    } }, { claim: { jobId: 'j', waitMs: 0, attempt: 1 } });
    native.close();
}

/** Two assistant runs: one the service refused and one somebody stopped. */
function assistantRun({ runId, kind, payload }: { runId: string; kind: 'error' | 'cancelled'; payload: object }) {
    const run = recorder.assistant.start({ runId, conversationId: 'chat', prompt: 'fixture', bearer: 'fixture-bearer-token',
        context: { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'fixture', traceId: 'fixture' } });
    const event = { protocolVersion: 1, eventId: runId, sequence: 1, kind, runId, correlationId: 'fixture', traceId: 'fixture', payload } as Parameters<typeof run.observe>[0];
    run.incident(event);
    run.observe(event);
}

beforeAll(async () => {
    recorder = await openRecorder();
    await failingJob();
    assistantRun({ runId: 'refused', kind: 'error', payload: { code: 'unavailable', category: 'RATE_LIMITED', detail: 'Too many requests' } });
    assistantRun({ runId: 'stopped', kind: 'cancelled', payload: {} });
    keepError({ port: recorder.local, operation: 'unknown', error: new Error('unrelated') });
    await recorder.observability.dispose();
    // The store folds a flood of equal spans, so a trace longer than one answer is written straight to its table.
    const db = new Database(recorder.path);
    db.exec(`WITH RECURSIVE many(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM many WHERE i<501)
        INSERT INTO spans(app, scenario, "commit", trace_id, span_id, kind, name, started_at, ended_at, outcome, failed, attributes)
        SELECT 'open-marketing', 'default', 'release', 'long', i, 'operation', 'work', i, i, 'ok', 0, '{}' FROM many`);
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.close();
});
afterAll(async () => { await recorder.close({}); });

it.each(['trace', 'job'] as const)('orders only linked evidence for a %s without writing', by => {
    const before = readFileSync(recorder.path);
    const text = by === 'trace' ? explainFailure({ path: recorder.path, trace }) : explainFailure({ path: recorder.path, job: 'j' });
    expect(text).toMatch(/recovered.*SQLITE_BUSY[\s\S]*fallback.*stale fallback[\s\S]*failure.*no such column: value_json[\s\S]*final failure.*unavailable The write failed/);
    expect(text).not.toContain('unrelated');
    expect(readFileSync(recorder.path)).toEqual(before);
});

it('names why a run failed, and calls a stopped one cancelled', () => {
    expect(explainFailure({ path: recorder.path, run: 'refused' })).toMatch(/final failure +run +RATE_LIMITED Too many requests/);
    const stopped = explainFailure({ path: recorder.path, run: 'stopped' });
    expect(stopped).toMatch(/cancelled +run/);
    expect(stopped).not.toMatch(/fail/);
});

it('distinguishes missing evidence, unreadable stores, recording off and cutoffs', () => {
    const { path } = recorder;
    expect(explainFailure({ path, trace: 'missing' })).toContain('no cause was recorded');
    expect(explainFailure({ path: path + '.missing', run: 'r' })).toContain('store unreadable');
    expect(explainFailure({ path, trace, recording: false })).toContain('recording off');
    expect(explainFailure({ path, trace: 'long' })).toContain('results cut short');
});
