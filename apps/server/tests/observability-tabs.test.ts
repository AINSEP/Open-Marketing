/** Each Observability tab reads its own rows from the local store, so what OM records has to arrive in
 * the form that tab reads. These go in through OM's timing and come back out through the tab routes. */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDefaultLocalTrace } from '@jini-ai/provider-plugins/observability-sqlite-trace/default';
import { createTracker } from '@jini-ai/observability/node';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { handleObservabilityRequest } from '../src/inbound/observability.js';
import { forLocalStore } from '../src/observability/local-store.js';
import { bindDiagnosticReads } from '../src/observability/read-routes.js';
import { createObservabilityService } from '../src/observability/service.js';
import { createSpanOverrides } from '../src/observability/span-overrides.js';
import { createBootPhases, createTiming } from '../src/observability/timing.js';

const traceparent = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';

let dataDir: string;
let store: NonNullable<ReturnType<typeof openDefaultLocalTrace>>;

beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'om-tabs-'));
    const opened = openDefaultLocalTrace({ appName: 'fixture', dataDir });
    if (!opened) throw new Error('Fixture trace store unavailable');
    store = opened;
    await store.open();
});

afterEach(async () => {
    await store.close();
    await rm(dataDir, { recursive: true, force: true });
});

/** OM's timing over the real store, and a read of one tab's route. */
function subject() {
    const port = forLocalStore({ port: store.observability });
    const timing = createTiming({ tracker: createTracker({ observability: port }), port,
        local: { port, overrides: createSpanOverrides(), signals: store.signals } });
    const since = String(Date.now() - 60_000);
    const services = { observability: createObservabilityService({ timing, now: Date.now },
        { readDiagnostics: bindDiagnosticReads({ reader: store.timings }) }) };
    async function rows({ path }: { path: string }, optional: { query?: Record<string, string> } = {}) {
        const response = await handleObservabilityRequest({ services, request: { method: 'GET',
            path: '/api/observability/data/' + path, query: { since, ...optional.query } } as never });
        return (response.body as { rows: Record<string, unknown>[] }).rows;
    }
    return { timing, rows };
}

it('records a request and its slow query as the Server and Database tabs read them', async () => {
    const { timing, rows } = subject();
    await timing.request({ request: { method: 'GET', path: '/api/status', headers: {} } as never, run: async () => {
        timing.query({ durationMs: 60, failed: false, describe: () => ({ operation: 'select', table: 'campaign' }) });
        return { status: 200, body: {} };
    } });

    expect(await rows({ path: 'timings' }, { query: { kinds: 'http.request' } }))
        .toEqual([expect.objectContaining({ kind: 'http.request', name: 'GET /api/status', count: 1 })]);
    expect(await rows({ path: 'timings' }, { query: { kinds: 'db.query' } }))
        .toEqual([expect.objectContaining({ kind: 'db.query', name: 'select campaign', count: 1 })]);
});

it('records a background job for the Jobs tab, with its failure code', async () => {
    const { timing, rows } = subject();
    await timing.job({ kind: 'report', run: async () => ({ ok: true }), failed: () => false },
        { claim: { jobId: 'job-1', waitMs: 5, attempt: 2 } });
    await timing.job({ kind: 'sync', run: async () => ({ error: { code: 'unavailable' } }), failed: () => true });

    const jobs = await rows({ path: 'jobs' });
    expect(jobs).toEqual(expect.arrayContaining([
        expect.objectContaining({ jobId: 'job-1', name: 'report', state: 'succeeded', attempt: 2, errorCode: null }),
        expect.objectContaining({ name: 'sync', state: 'failed', attempt: 1, errorCode: 'unavailable' }),
    ]));
    expect(jobs).toHaveLength(2);
});

it('records each start-up step for the Start-up tab, including one that failed', async () => {
    const { timing, rows } = subject();
    const phases = createBootPhases();
    phases.enter({ name: 'database' });
    await expect(phases.step({ name: 'add-on copy: fixture', run: async () => { throw new Error('no'); } })).rejects.toThrow('no');
    timing.boot({ phases: phases.finish(), steps: phases.steps() });

    const steps = await rows({ path: 'startup' });
    expect(steps).toEqual(expect.arrayContaining([
        expect.objectContaining({ step: 'server', name: 'database', role: 'daemon', outcome: 'ready' }),
        expect.objectContaining({ step: 'add-on', name: 'add-on copy: fixture', role: 'daemon', outcome: 'failed' }),
    ]));
    expect(steps).toHaveLength(2);
});

it('records an opened page for the Pages tab', async () => {
    const { timing, rows } = subject();
    const opened = { name: 'page.open' as const, startedAt: Date.now() - 500, durationMs: 400, traceparent };
    timing.browser({ spans: [
        { ...opened, label: 'docs', outcome: 'ok', vitals: { ttfbMs: 10, fcpMs: 100, lcpMs: 200 } },
        { ...opened, label: 'slides', outcome: 'aborted' },
    ] });

    expect(await rows({ path: 'page-paints' })).toEqual([expect.objectContaining({ page: 'docs', navigation: 'first_load',
        firstByteMs: 10, firstContentMs: 100, largestContentMs: 200 })]);
});
