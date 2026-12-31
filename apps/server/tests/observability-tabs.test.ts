/** Each Observability tab reads its own rows from the local store, so what OM records has to arrive in
 * the form that tab reads. These go in through OM's timing and come back out through the tab routes. */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDefaultLocalTrace } from '@jini-ai/provider-plugins/observability-sqlite-trace/default';
import { createTracker } from '@jini-ai/observability/node';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bindObservability } from '../src/composition/observability.js';
import { createNodeBootIo } from '../src/composition/serve.js';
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


it('counts the same settled page opens in Page speed and Details', async () => {
    const now = Date.now();
    const [trace, span] = traceparent.split('-').slice(1, 3);
    const query = { appVersion: '1.2.3', since: String(now - 300), until: String(now) };
    const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
    const io = createNodeBootIo({ projectRoot, studioRoot: dataDir, ready() {} });
    const observability = await bindObservability({ config: { path: join(dataDir, 'page-counts.sqlite'), scenario: 'default',
        commit: 'release', capture: 'metadata' }, appDb: join(dataDir, 'app.sqlite'), projectRoot, ownerToken: 'fixture',
        sessionTokens: [], clock: { now: () => now }, env: { OM_APP_VERSION: '1.2.3' },
        openSqlite: io.openSqlite, loadModule: io.loadPluginModule });
    try {
        observability.timing.browser({ spans: [
            { name: 'page.open', label: 'marketplace-plugins', startedAt: now - 300, durationMs: 250, outcome: 'ok',
                traceparent, vitals: { fcpMs: 90 } },
            { name: 'page.open', label: 'marketplace-plugins', startedAt: now - 200, durationMs: 20, outcome: 'aborted',
                traceparent: `00-${trace}-${span!.replace(/.$/, '8')}-01` },
            { name: 'page.open', label: 'marketplace-plugins', startedAt: now - 100, durationMs: 50, outcome: 'error',
                traceparent: `00-${trace}-${span!.replace(/.$/, '9')}-01` },
            // An open that started before the range is outside it, even if its paint is inside.
            { name: 'page.open', label: 'marketplace-plugins', startedAt: now - 400, durationMs: 350, outcome: 'ok',
                traceparent: `00-${trace}-${span!.replace(/.$/, 'a')}-01`, vitals: { fcpMs: 150 } },
        ] });
        await vi.waitFor(async () => {
            const details = await handleObservabilityRequest({ services: { observability: observability.service },
                request: { method: 'GET', path: '/api/observability/summary', query } });
            expect(details.body).toMatchObject({ ok: true, value: { groups: [expect.objectContaining({
                name: 'page.open', label: 'marketplace-plugins', count: 3, failures: 1 })] } });
        }, { timeout: 15000 });
        const response = await observability.service.readDiagnostics!({ request: { method: 'GET', path: '/api/observability/data/page-paints/totals', query } });
        expect(response?.body).toMatchObject({ rows: [{ page: 'marketplace-plugins', views: 3, firstContentMs: { samples: 1, p50: 90 } }] });
    } finally { await observability.dispose(); }
}, 30000);

it('saves fast constraint failures and failed boot spans without SQL values', async () => {
    const { timeDatabase } = await import('../src/observability/database-timing.js');
    const path = join(dataDir, 'failures.sqlite');
    const appDb = join(dataDir, 'app.sqlite');
    const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
    const io = createNodeBootIo({ projectRoot, studioRoot: dataDir, ready() {} });
    const observer = await bindObservability({ config: { path, scenario: 'default', commit: 'release', capture: 'metadata' },
        appDb, projectRoot, ownerToken: 'fixture', sessionTokens: [], clock: { now: Date.now }, env: {},
        openSqlite: io.openSqlite, loadModule: io.loadPluginModule });
    const native = new Database(appDb);
    try {
        timeDatabase({ native, sink: observer.timing.query });
        native.exec('CREATE TABLE item (value TEXT UNIQUE)');
        const insert = native.prepare('INSERT INTO item VALUES (?)');
        insert.run('private-message');
        expect(() => insert.run('private-message')).toThrow(/UNIQUE/);
        expect(() => native.prepare('SELECT * FROM missing')).toThrow(/no such table/);
        const phases = createBootPhases();
        phases.enter({ name: 'database' });
        await expect(phases.step({ name: 'copy', run: async () => { throw Error('private-message'); } })).rejects.toThrow('private-message');
        observer.timing.boot({ phases: phases.finish(), steps: phases.steps() });
    } finally { native.close(); await observer.dispose(); }
    const db = new Database(path, { readonly: true });
    try {
        const failures = db.prepare("SELECT CASE WHEN kind = 'db.query' THEN kind ELSE name END AS name, attributes FROM spans WHERE failed = 1").all();
        expect(JSON.stringify(failures)).not.toContain('private-message');
        expect(failures.filter(row => (row as { name: string }).name === 'db.query')).toHaveLength(2);
        expect(failures).toEqual(expect.arrayContaining(['db.query', 'server.boot.phase', 'server.boot'].map(name => expect.objectContaining({ name }))));
    } finally { db.close(); }
});

it('preserves the SQLite error when the timing sink throws', async () => {
    const { timeDatabase } = await import('../src/observability/database-timing.js');
    const native = new Database(join(dataDir, 'sink.sqlite'));
    try {
        timeDatabase({ native, sink: () => { throw Error('sink'); } });
        expect(() => native.prepare('SELECT abs(-9223372036854775808)').get()).toThrow(/integer overflow/);
        expect(native.prepare('SELECT 1 AS value').get()).toEqual({ value: 1 });
    } finally { native.close(); }
});

it('stores the same cancellation on the server and the screen, without counting a fault', async () => {
    const path = join(dataDir, 'outcomes.sqlite');
    const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
    const io = createNodeBootIo({ projectRoot, studioRoot: dataDir, ready() {} });
    const observer = await bindObservability({ config: { path, scenario: 'default', commit: 'release', capture: 'metadata' },
        appDb: join(dataDir, 'app.sqlite'), projectRoot, ownerToken: 'fixture', sessionTokens: [], clock: { now: Date.now }, env: {},
        openSqlite: io.openSqlite, loadModule: io.loadPluginModule });
    try {
        await observer.timing.request({ request: { method: 'GET', path: '/api/status', headers: { traceparent } },
            run: async () => ({ status: 409, body: { ok: false, error: { code: 'cancelled', message: 'private-message', retryable: false } } }) });
        observer.timing.browser({ spans: [
            { name: 'studio.operation', label: 'api.snapshot', traceparent, startedAt: Date.now(), durationMs: 1, outcome: 'cancelled' },
            { name: 'studio.dropped', label: 'capture.capacity', count: 3, traceparent: traceparent.replace('00f067', '11f067'),
                startedAt: Date.now(), durationMs: 0, outcome: 'ok' },
        ] });
    } finally { await observer.dispose(); }
    const db = new Database(path, { readonly: true });
    try {
        const rows = db.prepare('SELECT name, outcome, failed, attributes FROM spans').all();
        expect(JSON.stringify(rows)).not.toContain('private-message');
        expect(rows).toContainEqual(expect.objectContaining({ name: 'studio.dropped', attributes: expect.stringContaining('"om.dropped":3') }));
        for (const name of ['studio.operation', 'http.outcome'])
            expect(rows).toContainEqual(expect.objectContaining({ name, outcome: 'cancelled', failed: 0 }));
    } finally { db.close(); }
});
