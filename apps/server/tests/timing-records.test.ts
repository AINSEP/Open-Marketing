import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { createNoopTracker } from '@jini-ai/observability';
import { admitTelemetryAttributes, createNoopObservabilityPort, type ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { observabilitySummarySchema, traceDetailSchema } from '@open-marketing/contracts';
import { createLogObserver } from '../src/composition/log-observer.js';
import { otelSettings } from '../src/composition/otel-trace.js';
import { handleObservabilityRequest } from '../src/inbound/observability.js';
import { describeStatement, timeDatabase } from '../src/observability/database-timing.js';
import { forLocalStore } from '../src/observability/local-store.js';
import { createTraceReader, percentile } from '../src/observability/reader.js';
import { routeLabel } from '../src/observability/route-label.js';
import { createObservabilityService } from '../src/observability/service.js';
import { createSpanOverrides } from '../src/observability/span-overrides.js';
import { createBootPhases, createTiming, parseTraceparent } from '../src/observability/timing.js';
import { openRecorder } from './recorder.fixture.js';

const traceId = '4bf92f3577b34da6a3ce929d0e0e4736';
const traceparent = '00-' + traceId + '-00f067aa0ba902b7-01';

describe('route labels', () => {
    it('keeps ids, queries and asset names out of labels', () => {
        expect(routeLabel({ method: 'GET', path: '/api/observability/traces/' + traceId })).toBe('GET /api/observability/traces/:traceId');
        expect(routeLabel({ method: 'GET', path: '/assets/index-a1b2.js' })).toBe('GET /:studioAsset');
        expect(routeLabel({ method: 'POST', path: '/private/person@example.test' })).toBe('POST unmatched');
    });
});

describe('statements', () => {
    it('reads keywords only', () => {
        expect(describeStatement({ sql: "SELECT secret FROM lead WHERE email='person@example.test'" })).toEqual({ operation: 'select', table: 'lead' });
    });

    it('times each run without changing the result', () => {
        const native = new Database(':memory:');
        const sink = vi.fn();
        timeDatabase({ native, sink });
        native.prepare('CREATE TABLE item (id INTEGER)').run();
        native.prepare('INSERT INTO item (id) VALUES (?)').run(1);
        expect(native.prepare('SELECT id FROM item').all()).toEqual([{ id: 1 }]);
        expect(sink).toHaveBeenLastCalledWith(expect.objectContaining({ failed: false }));
        expect(sink.mock.lastCall![0].describe()).toEqual({ operation: 'select', table: 'item' });
        native.close();
    });

    it('times a batch, and a row by row read once, by the reads alone', () => {
        const native = new Database(':memory:');
        const sink = vi.fn();
        timeDatabase({ native, sink });
        expect(native.exec('CREATE TABLE item (id INTEGER); INSERT INTO item VALUES (1), (2), (3)')).toBe(native);
        const last = () => { const [{ durationMs, failed, describe }] = sink.mock.lastCall!; return { durationMs, failed, ...describe() }; };
        expect(last()).toMatchObject({ failed: false, operation: 'create', table: 'item' });
        sink.mockClear();
        const ids: unknown[] = [];
        for (const row of native.prepare('SELECT id FROM item').pluck().iterate()) {
            ids.push(row);
            const until = performance.now() + 20;
            while (performance.now() < until) { /* The caller's own work between two rows. */ }
        }
        expect(ids).toEqual([1, 2, 3]);
        expect(sink).toHaveBeenCalledTimes(1);
        expect(last()).toMatchObject({ failed: false, operation: 'select', table: 'item' });
        expect(last().durationMs).toBeLessThan(40);
        sink.mockClear();
        for (const _row of native.prepare('SELECT id FROM item').iterate()) break;
        expect(sink).toHaveBeenCalledTimes(1);
        // The cursor is closed, or this write would be refused.
        native.prepare('DELETE FROM item').run();
        sink.mockClear();
        expect(() => native.exec('DROP TABLE missing')).toThrow(/no such table/);
        expect(last()).toMatchObject({ failed: true, operation: 'drop' });
        native.close();
    });
});

describe('timing', () => {
    it('accepts only a well formed traceparent', () => {
        expect(parseTraceparent({ value: traceparent })).toEqual({ traceId, spanId: '00f067aa0ba902b7' });
        expect(parseTraceparent({ value: '00-' + '0'.repeat(32) + '-00f067aa0ba902b7-01' })).toBeUndefined();
    });

    it('accepts no browser span when nothing is stored locally', () => {
        const timing = createTiming({ tracker: createNoopTracker({}), port: createNoopObservabilityPort({}) });
        expect(timing.browser({ spans: [{ name: 'page.open', label: '/', startedAt: 1, durationMs: 2, outcome: 'ok', traceparent }] })).toBe(0);
    });

    it('runs a queued job under the request that asked for it', async () => {
        const recorder = await openRecorder();
        try {
            const run = async () => 'done';
            await recorder.observability.timing.job({ kind: 'report', run, failed: () => false }, { claim: { waitMs: 1, attempt: 1, traceparent, jobId: 'asked' } });
            await recorder.observability.timing.job({ kind: 'report', run, failed: () => false }, { claim: { waitMs: 1, attempt: 1, jobId: 'own' } });
            const [asked, own] = await recorder.spans({ name: 'job.run' });
            expect(asked).toMatchObject({ traceId, outcome: 'ok', failed: 0, attributes: expect.objectContaining({ 'om.parent_span_id': '00f067aa0ba902b7' }) });
            expect(own!.traceId).not.toBe(traceId);
            expect(own!.attributes).not.toHaveProperty('om.parent_span_id');
            expect(await recorder.jobs({})).toEqual([expect.objectContaining({ jobId: 'asked', traceId, state: 'succeeded', code: null }),
                expect.objectContaining({ jobId: 'own', traceId: own!.traceId })]);
        } finally { await recorder.close({}); }
    });

    it('stores a page the person left as not failed, unlike an error or a timeout', async () => {
        const recorder = await openRecorder();
        try {
            const outcomes = ['aborted', 'error', 'timeout'] as const;
            const at = Date.now() - 1000;
            recorder.observability.timing.browser({ spans: outcomes.map((outcome, index) => ({ name: 'page.open', label: 'docs', startedAt: at + index, durationMs: 2, outcome,
                traceparent: traceparent.replace('00f067', index + '0f067') })) });
            expect((await recorder.spans({ name: 'page.open' })).map(row => [row.outcome, row.failed, row.startedAt, row.endedAt]))
                .toEqual([['aborted', 0, at, at + 2], ['error', 1, at + 1, at + 3], ['timeout', 1, at + 2, at + 4]]);
        } finally { await recorder.close({}); }
    });

    it('gives an enclosing span back its own ids and times after a span recorded inside it', () => {
        const overrides = createSpanOverrides({ now: () => 7 });
        const { now, mintId } = overrides.factoryOptions;
        const outer = { traceId: 'a'.repeat(32), spanId: 'a'.repeat(16), times: [1, 2] };
        const inner = { traceId: 'b'.repeat(32), spanId: 'b'.repeat(16), times: [5] };
        overrides.with({ work: () => {
            expect(now()).toBe(1);
            overrides.with({ work: () => { expect([mintId({ bytes: 16 }), mintId({ bytes: 8 }), now(), now()]).toEqual([inner.traceId, inner.spanId, 5, 7]); } }, inner);
            expect(() => overrides.with({ work: () => { throw new Error('inner'); } }, inner)).toThrow('inner');
            expect([mintId({ bytes: 16 }), mintId({ bytes: 8 }), now()]).toEqual([outer.traceId, outer.spanId, 2]);
        } }, outer);
        expect(now()).toBe(7);
        expect(mintId({ bytes: 16 })).not.toMatch(/^(a+|b+)$/);
    });

    it('hands a request verdict to the store beside its status', () => {
        const end = vi.fn();
        const port = forLocalStore({ port: { ...createNoopObservabilityPort({}), trackRequest: () => ({ end }) } });
        const finish = (ended: { outcome: string; failed: boolean; status?: number }) => port.trackOperation({ name: 'http GET /api/status', attributes: { 'http.method': 'GET' } })
            .end({ outcome: ended.outcome, failed: ended.failed, ...(ended.status ? { attributes: { 'http.status_code': ended.status } } : {}) });
        finish({ outcome: 'error', failed: true, status: 200 });
        finish({ outcome: 'cancelled', failed: false, status: 503 });
        finish({ outcome: 'error', failed: true });
        expect(end.mock.calls.map(([ended]) => [ended.outcome, ended.failed, ended.statusCode])).toEqual([['error', true, 200], ['cancelled', false, 503], ['error', true, 500]]);
    });
});

function spans(): Database.Database {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE spans (trace_id TEXT, span_id TEXT, parent_span_id TEXT, kind TEXT, name TEXT, started_at INTEGER,
        ended_at INTEGER, outcome TEXT, failed INTEGER, attributes TEXT)`);
    const add = db.prepare('INSERT INTO spans VALUES (?,?,NULL,\'operation\',?,?,?,\'ok\',?,?)');
    for (let index = 1; index <= 100; index += 1)
        add.run(traceId, String(index).padStart(16, '0'), 'http GET /api/status', 1000, 1000 + index, index > 98 ? 1 : 0, JSON.stringify({ 'om.label': 'GET /api/status' }));
    return db;
}

describe('reader', () => {
    it('uses nearest rank percentiles', () => {
        expect(percentile({ sorted: [1, 2, 3, 4], rank: 50 })).toBe(2);
        expect(percentile({ sorted: [], rank: 99 })).toBe(0);
    });

    it('still counts page opens when more newer spans of other work exist than one read holds', async () => {
        const db = spans();
        db.prepare("INSERT INTO spans VALUES (?,?,NULL,'operation','page.open',100,110,'ok',0,?)").run(traceId, 'b'.repeat(16), JSON.stringify({ 'om.label': 'docs' }));
        db.exec(`WITH RECURSIVE later(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM later WHERE n < 200000)
            INSERT INTO spans SELECT '${traceId}', printf('%016d', n), NULL, 'db.query', 'db.query', 1000, 1001, 'ok', 0, '{}' FROM later`);
        const reader = createTraceReader({ open: () => db, now: () => 2000 });
        expect(await reader.pageTotals({ since: 0 })).toEqual({ rows: [expect.objectContaining({ page: 'docs', views: 1 })], truncated: false });
        reader.close();
    }, 30000);

    it('groups stored spans with counts, failures and the slowest traces', async () => {
        const db = spans();
        const reader = createTraceReader({ open: () => db, now: () => 2000 });
        const summary = await reader.summary({ window: '1h' });
        expect(summary.groups).toEqual([expect.objectContaining({ name: 'http', label: 'GET /api/status', count: 100, failures: 2,
            p50Ms: 50, p90Ms: 90, p95Ms: 95, p99Ms: 99 })]);
        expect(summary.groups[0]!.slowest[0]).toMatchObject({ traceId, durationMs: 100, failed: true });
        // An existing file gets the index that keeps opening one trace from scanning every span.
        expect(db.prepare<[string], { detail: string }>('EXPLAIN QUERY PLAN SELECT span_id FROM spans WHERE trace_id = ?').all(traceId))
            .toEqual([expect.objectContaining({ detail: expect.stringContaining('om_spans_by_trace') })]);
        expect(reader.trace({ traceId }).spans).toHaveLength(100);
        reader.close();
    });

    it('keeps a label with a space through the local store and reads it back as written', async () => {
        const trackOperation = vi.fn<ObservabilityPort['trackOperation']>();
        const reportError = vi.fn<ObservabilityPort['reportError']>();
        const port = forLocalStore({ port: { ...createNoopObservabilityPort({}), trackOperation, reportError } });
        port.trackOperation({ name: 'db.query', attributes: { 'om.label': 'select campaigns', 'http.route': 'select campaigns', 'om.duration_ms': 7 } });
        const saved = trackOperation.mock.calls[0]![0].attributes!;
        // What the store itself keeps of them: nothing may be dropped.
        expect(admitTelemetryAttributes(saved, { alias: raw => raw, mask: text => text })).toEqual(saved);

        const db = spans();
        db.prepare("INSERT INTO spans VALUES (?,?,NULL,'operation','db.query',1000,1007,'ok',0,?)").run(traceId, 'a'.repeat(16), JSON.stringify(saved));
        const reader = createTraceReader({ open: () => db, now: () => 2000 });
        expect((await reader.summary({ window: '1h' })).groups).toContainEqual(expect.objectContaining({ name: 'db.query', label: 'select campaigns', count: 1 }));
        expect(reader.trace({ traceId }).spans.find(span => span.spanId === 'a'.repeat(16))?.attributes)
            .toEqual({ 'om.label': 'select campaigns', 'http.route': 'select campaigns', 'om.duration_ms': 7 });
        reader.close();

        // Already masked on the way in. Naming the keys again would blank the trace's later AI rows.
        port.reportError({ error: new Error('masked'), context: { operation: 'om.fixture', exactSecrets: ['run-key'] } });
        expect(reportError.mock.calls[0]![0].context).toEqual({ operation: 'om.fixture', exactSecrets: [] });
    });

    it('counts a folded row as all the calls it stands for, under the same label', async () => {
        const db = spans();
        const add = db.prepare("INSERT INTO spans VALUES (?,?,NULL,'operation',?,1000,?,'ok',0,?)");
        // As the store writes them: no label of OM's own, only its grouping attributes.
        add.run(traceId, 'd'.repeat(16), 'http GET /api/status', 1040, JSON.stringify({ 'repeat.count': 900, 'repeat.total_ms': 9000, 'repeat.max_ms': 40 }));
        add.run(traceId, 'e'.repeat(16), 'job.run', 1020, JSON.stringify({ 'http.route': 'report', 'repeat.count': 3, 'repeat.total_ms': 30, 'repeat.max_ms': 20 }));
        const reader = createTraceReader({ open: () => db, now: () => 2000 });
        expect((await reader.summary({ window: '1h' })).groups).toEqual([
            expect.objectContaining({ name: 'http', label: 'GET /api/status', count: 1000, failures: 2, p50Ms: 10, p99Ms: 90 }),
            expect.objectContaining({ name: 'job.run', label: 'report', count: 3, p50Ms: 10, p99Ms: 10, slowest: [expect.objectContaining({ durationMs: 20 })] }),
        ]);
        reader.close();
    });

    it('keeps a page the person left out of failures and timings', async () => {
        const db = spans();
        const add = db.prepare("INSERT INTO spans VALUES (?,?,NULL,'operation','page.open',1000,?,?,?,?)");
        const docs = JSON.stringify({ 'om.label': 'docs' });
        add.run(traceId, 'a'.repeat(16), 1900, 'ok', 0, docs);
        // Stored as failed by an earlier version.
        add.run(traceId, 'b'.repeat(16), 1100, 'aborted', 1, docs);
        add.run(traceId, 'c'.repeat(16), 1050, 'aborted', 0, JSON.stringify({ 'om.label': 'slides' }));
        const reader = createTraceReader({ open: () => db, now: () => 2000 });
        const groups = (await reader.summary({ window: '1h' })).groups.filter(group => group.name === 'page.open');
        expect(groups).toEqual([
            expect.objectContaining({ label: 'docs', count: 2, failures: 0, p50Ms: 900, p99Ms: 900, slowest: [expect.objectContaining({ durationMs: 900 })] }),
            // Nothing finished here, so the time until the person left is the floor, not zero.
            expect.objectContaining({ label: 'slides', count: 1, failures: 0, p50Ms: 50 }),
        ]);
        expect(reader.trace({ traceId }).spans.find(span => span.spanId === 'b'.repeat(16))).toMatchObject({ outcome: 'aborted', failed: false });
        reader.close();
    });

    it('gives the add-on copy steps one summary row, and names each one in its trace', async () => {
        const db = spans();
        const add = db.prepare("INSERT INTO spans VALUES (?,?,NULL,'operation','server.boot.phase',1000,?,'ok',0,?)");
        for (const [index, label] of ['add-on copy: alpha', 'add-on copy: beta'].entries())
            add.run(traceId, String(index).padStart(16, 'a'), 1010, JSON.stringify({ 'om.label': label }));
        const reader = createTraceReader({ open: () => db, now: () => 2000 });
        const groups = (await reader.summary({ window: '1h' })).groups.filter(group => group.name === 'server.boot.phase');
        expect(groups).toEqual([expect.objectContaining({ label: 'add-on copies', count: 2 })]);
        expect(reader.trace({ traceId }).spans.map(span => span.label)).toEqual(expect.arrayContaining(['add-on copy: alpha', 'add-on copy: beta']));
        reader.close();
    });

    it('reads as far back as the shared page header asks', async () => {
        const db = spans();
        const reader = createTraceReader({ open: () => db, now: () => 40 * 86_400_000 });
        expect((await reader.summary({ window: '30d' })).groups).toEqual([]);
        expect(observabilitySummarySchema.parse(await reader.summary({ window: 'all' }))).toMatchObject({ window: 'all', from: 0,
            groups: [expect.objectContaining({ label: 'GET /api/status', count: 100 })] });
        reader.close();
    });

    it('reports a failed write until a newer record is stored', async () => {
        const db = spans();
        let failedAt: number | null = null;
        const reader = createTraceReader({ open: () => db, now: () => 2000 }, { failedAt: () => failedAt });
        const saveFailed = async () => (await reader.summary({ window: '1h' })).status.saveFailed;
        expect(await saveFailed()).toBe(false);
        failedAt = 1500;
        expect(await saveFailed()).toBe(true);
        failedAt = 500;
        expect(await saveFailed()).toBe(false);
        reader.close();
    });

    it('reads back a span longer than the browser input limit', async () => {
        const db = spans();
        db.prepare("INSERT INTO spans VALUES (?,?,NULL,'operation','job.run',?,?,'ok',0,'{}')").run(traceId, 'f'.repeat(16), 1000, 7_201_000);
        const reader = createTraceReader({ open: () => db, now: () => 8_000_000 });
        const summary = observabilitySummarySchema.parse(await reader.summary({ window: '24h' }));
        expect(summary.groups[0]).toMatchObject({ name: 'job.run', p99Ms: 7_200_000 });
        expect(traceDetailSchema.parse(reader.trace({ traceId })).spans).toContainEqual(expect.objectContaining({ durationMs: 7_200_000 }));
        reader.close();
    });

    it('summarizes only spans that started within the reported window', async () => {
        const db = spans();
        const now = 8_000_000;
        const from = now - 3_600_000;
        const add = db.prepare("INSERT INTO spans VALUES (?,?,NULL,'operation','page.open',?,?,'ok',0,'{}')");
        for (const [index, at] of [from - 1, from, now, now + 1].entries()) {
            add.run(traceId, '1'.repeat(15) + index, at, at);
        }
        const reader = createTraceReader({ open: () => db, now: () => now });
        try {
            expect(await reader.summary({ window: '1h' })).toMatchObject({ from, to: now,
                groups: [{ name: 'page.open', count: 2, slowest: [{ startedAt: now }, { startedAt: from }] }] });
        } finally { reader.close(); }
    });
});

describe('unreadable trace file', () => {
    it('answers as not recording, warns once, leaves the file and recovers', async () => {
        const folder = await mkdtemp(join(tmpdir(), 'om-trace-'));
        const path = join(folder, 'observability.sqlite');
        const garbage = 'not a database '.repeat(100);
        await writeFile(path, garbage);
        const warn = vi.fn();
        const reader = createTraceReader({ open: () => new Database(path), now: () => 2000 }, { warn });
        expect(await reader.summary({ window: '1h' })).toMatchObject({ recording: false, groups: [] });
        expect(reader.trace({ traceId })).toEqual({ traceId, truncated: false, spans: [] });
        expect(warn).toHaveBeenCalledTimes(1);
        expect(await readFile(path, 'utf8')).toBe(garbage);
        await rm(path);
        expect((await reader.summary({ window: '1h' })).recording).toBe(true);
        reader.close();
        await rm(folder, { recursive: true, force: true });
    });
});

describe('owner endpoints', () => {
    const service = createObservabilityService({ timing: createTiming({ tracker: createNoopTracker({}), port: createNoopObservabilityPort({}) }), now: () => 5 });
    const call = ({ method, path, body, query }: { method: string; path: string; body?: unknown; query?: Record<string, string> }) =>
        handleObservabilityRequest({ services: { observability: service }, request: { method, path, query, headers: {},
            readBody: async () => ({ ok: true, value: body }) } as never });

    it('answers with no records when there is no local store', async () => {
        expect((await call({ method: 'GET', path: '/api/observability/summary' })).body)
            .toEqual({ ok: true, value: { window: '24h', from: 5, to: 5, recording: false, truncated: false, groups: [],
                status: { lastRecordAt: null, records: 0, fileBytes: null, saveFailed: false, exporting: false } } });
        expect((await call({ method: 'GET', path: '/api/observability/traces/' + traceId })).status).toBe(200);
    });

    it('uses the requested release when summarizing stored timings over HTTP', async () => {
        const db = spans();
        db.exec("ALTER TABLE spans ADD COLUMN launch_id TEXT; CREATE TABLE launches (launch_id TEXT, app_version TEXT)");
        db.exec("INSERT INTO launches VALUES ('first', '1.0.0'), ('second', '2.0.0')");
        db.exec("UPDATE spans SET launch_id = CASE WHEN ended_at <= 1010 THEN 'first' ELSE 'second' END");
        const reader = createTraceReader({ open: () => db, now: () => 2000 });
        const scoped = createObservabilityService({ timing: createTiming({ tracker: createNoopTracker({}),
            port: createNoopObservabilityPort({}) }), now: () => 2000 }, { reader });
        const response = await handleObservabilityRequest({ services: { observability: scoped },
            request: { method: 'GET', path: '/api/observability/summary', query: { appVersion: '1.0.0' } } });
        expect(response?.body).toMatchObject({ ok: true, value: { groups: [{ count: 10, p95Ms: 10 }] } });
        reader.close();
    });

    it('refuses unknown windows and malformed browser spans', async () => {
        expect((await call({ method: 'GET', path: '/api/observability/summary', query: { window: '1y' } })).status).toBe(400);
        expect((await call({ method: 'POST', path: '/api/observability/browser-spans', body: { spans: [{ name: 'other' }] } })).status).toBe(400);
    });
});

describe('boot steps', () => {
    it('keeps each step with its own times and counts, including one that failed', async () => {
        let at = 0;
        const phases = createBootPhases({ now: () => ++at });
        await phases.step({ name: 'add-ons: charts', run: async () => [1, 2] }, { counts: ({ result }) => ({ 'om.addons.revisions': result.length }) });
        await expect(phases.step({ name: 'add-on copy: fixture', run: async () => { throw new Error('no'); } })).rejects.toThrow('no');
        expect(phases.steps()).toEqual([
            { name: 'add-ons: charts', startedAt: 1, endedAt: 2, counts: { 'om.addons.revisions': 2 } },
            { name: 'add-on copy: fixture', startedAt: 3, endedAt: 4, failed: true },
        ]);
    });
});

describe('export and logs', () => {
    it('sends nothing until an endpoint is set', () => {
        expect(otelSettings({ env: {} })).toBeUndefined();
        expect(otelSettings({ env: { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:4318' } }))
            .toEqual({ endpoint: 'http://127.0.0.1:4318', serviceName: 'open-marketing' });
    });

    it('writes one JSON line carrying the running trace', () => {
        const lines: string[] = [];
        const observer = createLogObserver({ clock: { now: () => 0 }, write: ({ text }) => { lines.push(text); } },
            { activeIds: () => ({ traceId, spanId: '00f067aa0ba902b7' }) });
        observer.observe({ operation: 'server.boot', outcome: 'failed' } as never);
        expect(JSON.parse(lines[0]!)).toMatchObject({ time: '1970-01-01T00:00:00.000Z', level: 'error', message: 'server.boot failed', traceId, spanId: '00f067aa0ba902b7' });
    });
});

it('reads recorded errors and memory through the installed diagnostics routes', async () => {
    const { bindDiagnosticReads } = await import('../src/observability/read-routes.js');
    const { openDefaultLocalTrace } = await import('@jini-ai/provider-plugins/observability-sqlite-trace/default');
    const dataDir = await mkdtemp(join(tmpdir(), 'diagnostics-'));
    const store = openDefaultLocalTrace({ appName: 'fixture', dataDir });
    try {
        if (!store) throw new Error('Fixture trace store unavailable');
        await store.open();
        const at = Date.now();
        store.observability.reportError({ error: new Error('Fixture error'), context: { operation: 'fixture.run', origin: 'server' } });
        store.signals.record({ kind: 'resource_sample', at, role: 'daemon', pid: 42, rss: 1024,
            heapUsed: 512, external: null, arrayBuffers: null, cpuCores: null });
        const timing = createTiming({ tracker: createNoopTracker({}), port: createNoopObservabilityPort({}) });
        const readDiagnostics = bindDiagnosticReads({ reader: store.timings });
        const services = { observability: createObservabilityService({ timing, now: () => at }, { readDiagnostics }) };

        const errors = await handleObservabilityRequest({ request: { method: 'GET', path: '/api/observability/data/errors',
            query: { since: String(at - 1000) } }, services });
        expect(errors).toMatchObject({ status: 200, body: { rows: [{ origin: 'server', message: 'Fixture error', count: 1 }] },
            headers: { 'cache-control': 'no-store' } });
        const memory = await handleObservabilityRequest({ request: { method: 'GET', path: '/api/observability/data/resources/series',
            query: { since: String(at - 1000), bucketMs: '1000' } }, services });
        expect(memory).toMatchObject({ status: 200, body: { rows: [{ role: 'daemon', rssAverage: 1024 }] } });
        const write = await handleObservabilityRequest({ request: { method: 'POST', path: '/api/observability/data/errors' }, services });
        expect(write.status).toBe(404);
    } finally {
        await store?.close();
        await rm(dataDir, { recursive: true, force: true });
    }
});

it('names the navigation refusal without saving arbitrary response text', async () => {
    const recorder = await openRecorder();
    try {
        const response = { status: 403, rule: 'sandbox_navigation' as const, body: { ok: false, error: { code: 'forbidden', message: 'private-text' } } };
        const request = { method: 'POST' as const, path: '/api/runs/private-id/navigation' };
        expect(await recorder.observability.timing.request({ request, run: async () => response })).toBe(response);
        const rows = await recorder.errors({});
        expect(rows).toEqual([expect.objectContaining({ operation: 'http.refusal', message: 'sandbox_navigation', label: 'POST /api/runs/:id/navigation' })]);
        expect(JSON.stringify([rows, await recorder.query({ sql: 'SELECT * FROM spans' })])).not.toContain('private-');
    } finally { await recorder.close({}); }
});

it('answers a request even when the recorder is broken', async () => {
    const timing = createTiming({ tracker: createNoopTracker({}), port: { ...createNoopObservabilityPort({}), reportError: () => { throw Error('offline'); } } });
    const response = { status: 403, body: { ok: false } };
    expect(await timing.request({ request: { method: 'GET', path: '/api/status' }, run: async () => response })).toBe(response);
});
