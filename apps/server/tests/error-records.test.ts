import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createNoopTracker } from '@jini-ai/observability';
import { createTracker } from '@jini-ai/observability/node';
import { installServerCrashRecorder, keepDesktopCrashes, recordStartupWindow } from '../src/composition/crash-channel.js';
import { bindObservability } from '../src/composition/observability.js';
import { createNodeBootIo } from '../src/composition/serve.js';
import { maskedErrors } from '../src/observability/error-text.js';
import { keepError, keepPageError } from '../src/observability/errors.js';
import { createOutboundTiming } from '../src/observability/outbound.js';
import { createTiming } from '../src/observability/timing.js';
import { createRecentEvents } from '../src/recent-events.js';
import type { HttpRequest } from '../src/ports.js';

function reports() {
    const reportError = vi.fn();
    const port = maskedErrors({ port: { ...createNoopObservabilityPort({}), reportError } });
    const kept = () => reportError.mock.calls.map(([report]) => ({ message: report.error.message, ...report.context }));
    return { port, kept, timing: createTiming({ tracker: createNoopTracker({}), port }) };
}

const request = { method: 'GET', path: '/api/status', headers: {} } as unknown as HttpRequest;
const reply = ({ status, code }: { status: number; code: string }) => async () =>
    ({ status, body: { ok: false, error: { code, message: 'person@example.test' } } });

describe('error rows', () => {
    it('keeps a request that ends in 500 or throws, with its code and masked message', async () => {
        const { timing, kept } = reports();
        await timing.request({ request, run: reply({ status: 500, code: 'unavailable' }) });
        await timing.request({ request, run: reply({ status: 503, code: 'cancelled' }) });
        await timing.request({ request, run: reply({ status: 404, code: 'invalid_input' }) });
        await expect(timing.request({ request, run: async () => { throw new TypeError('person@example.test'); } })).rejects.toThrow(TypeError);
        expect(kept()).toEqual([
            { message: '[REDACTED:email]', operation: 'http.request', level: 'error', label: 'GET /api/status',
                attributes: { 'om.error': 'HttpError', 'om.code': 'unavailable', 'http.status_code': 500 } },
            { message: 'http_404', operation: 'http.refusal', level: 'error', label: 'GET /api/status',
                attributes: { 'om.error': 'RefusalError', 'http.status_code': 404 } },
            { message: '[REDACTED:email]', operation: 'http.request', level: 'error', label: 'GET /api/status',
                attributes: { 'om.error': 'TypeError' } },
        ]);
    });

    it('keeps one row for a throw inside a tracked span, and still raises it', async () => {
        const { port, kept } = reports();
        const timing = createTiming({ tracker: createTracker({ observability: port }), port });
        const thrown = new TypeError('broken');
        await expect(timing.request({ request, run: async () => { throw thrown; } })).rejects.toBe(thrown);
        await expect(timing.job({ kind: 'forms.ingress', run: async () => { throw thrown; }, failed: () => false })).rejects.toBe(thrown);
        expect(kept().map(row => row.operation)).toEqual(['http.request', 'job.run']);
    });

    it('keeps a failed job', async () => {
        const { timing, kept } = reports();
        await timing.job({ kind: 'forms.ingress', run: async () => ({ ok: true }), failed: ({ result }) => !result.ok });
        await timing.job({ kind: 'forms.ingress', run: async () => ({ ok: false, error: { code: 'timeout' } }), failed: ({ result }) => !result.ok });
        expect(kept()).toEqual([{ message: 'JobError', operation: 'job.run', level: 'error', label: 'forms.ingress',
            attributes: { 'om.error': 'JobError', 'om.code': 'timeout' } }]);
    });

    it('keeps a page error the browser sends and no other event', () => {
        const { port, kept } = reports();
        const events = createRecentEvents({}, { captured: ({ event }) => keepPageError({ port, event }) });
        events.capture({ event: { kind: 'product', name: 'screen.viewed', at: 1, screen: 'observability' } });
        events.capture({ event: { kind: 'error', name: 'studio.uncaught_error', at: 2, screen: 'observability',
            errorCode: 'unhandled_rejection', errorName: 'TypeError', location: 'index.js:4:9' } });
        expect(kept()).toEqual([{ message: 'observability: TypeError at index.js:4:9', operation: 'studio.uncaught_error', level: 'error', origin: 'page',
            attributes: { 'om.error': 'TypeError', 'om.code': 'unhandled_rejection', 'om.screen': 'observability', 'om.location': 'index.js:4:9' } }]);
    });

    it('keeps a window crash sent by the desktop app', () => {
        const { port, kept } = reports();
        let deliver: (input: { message: unknown }) => void = () => {};
        keepDesktopCrashes({ port, channel: { send() {}, onMessage: ({ listener }) => { deliver = listener; return () => {}; } } });
        deliver({ message: { om: 'signin', t: 'new' } });
        deliver({ message: { om: 'crash', t: 'renderer', reason: 'oom', exitCode: 9 } });
        expect(kept()).toEqual([{ message: 'ProcessGoneError', operation: 'desktop.crash', level: 'error', label: 'renderer',
            attributes: { 'om.error': 'ProcessGoneError', 'om.code': 'oom', 'om.exit_code': 9 } }]);
    });
});

it('writes error rows and memory samples into the local trace log', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'om-error-records-'));
    const path = join(directory, 'observability.sqlite');
    const io = createNodeBootIo({ projectRoot: fileURLToPath(new URL('../../../', import.meta.url)), studioRoot: directory, ready() {} });
    const outbound = createOutboundTiming();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
        const observability = await bindObservability({ config: { path, scenario: 'default', commit: 'release', capture: 'metadata' },
            outbound, openSqlite: io.openSqlite, loadModule: io.loadPluginModule, appDb: join(directory, 'app.sqlite'), projectRoot: directory,
            clock: { now: () => Date.now() }, env: {}, ownerToken: 'o'.repeat(32), sessionTokens: [] });
        await vi.advanceTimersByTimeAsync(30_000);
        vi.useRealTimers();
        keepError({ port: observability.port, operation: 'server.boot', error: new TypeError('no route to person@example.test') }, { label: 'add-ons' });
        const refused = new TypeError('Network rejected person@example.test');
        const fetch = outbound.wrap({ fetch: async () => { throw refused; } });
        await expect(fetch('https://fixture.example')).rejects.toBe(refused);
        await observability.dispose();
        const db = new Database(path, { readonly: true });
        try {
            const rows = db.prepare('SELECT operation, label, message, stack FROM errors').all();
            expect(rows).toEqual([
                { operation: 'server.boot', label: 'add-ons', message: 'no route to [REDACTED:email]', stack: expect.stringContaining('TypeError') },
                { operation: 'outbound.call', label: null, message: 'Network rejected [REDACTED:email]', stack: expect.stringContaining('TypeError') },
            ]);
            expect(JSON.stringify(rows)).not.toContain('person@example.test');
            expect(db.prepare('SELECT role FROM process_samples').all()).toEqual([{ role: 'daemon' }]);
        } finally { db.close(); }
    } finally {
        vi.useRealTimers();
        await rm(directory, { recursive: true, force: true });
    }
});

it('keeps one redacted crash record for a fatal server exception', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'om-crash-record-'));
    let emit: Parameters<Parameters<typeof installServerCrashRecorder>[0]['monitor']>[0]['listener'] = () => {};
    const dispose = vi.fn();
    try {
        const recorder = installServerCrashRecorder({ monitor: ({ listener }) => { emit = listener; return dispose; },
            stateRoot: directory, clock: { now: () => 1000 }, uptimeMs: () => 125 });
        emit({ origin: 'uncaughtException' });
        emit({ origin: 'unhandledRejection' });
        expect(await readdir(directory)).toEqual(['server-crash.json']);
        expect(JSON.parse(await readFile(join(directory, 'server-crash.json'), 'utf8'))).toEqual({
            at: 1000, uptimeMs: 125, origin: 'unhandledRejection',
        });
        recorder.dispose();
        expect(dispose).toHaveBeenCalledOnce();
    } finally { await rm(directory, { recursive: true, force: true }); }
});

it('traces the first 40 seconds from process start, including the time before the sink opened', () => {
    const recordFinished = vi.fn();
    const port = { ...createNoopObservabilityPort({}), recordFinished };
    let now = 11000;
    const schedule = vi.fn<(input: { afterMs: number; run(): void }) => () => void>(() => () => {});
    const stop = recordStartupWindow({ clock: { now: () => now }, startedAt: 1000, port, schedule });
    expect(schedule.mock.calls[0]?.[0].afterMs).toBe(30_000);
    now = 41000;
    schedule.mock.calls[0]?.[0].run();
    stop();
    expect(recordFinished).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        name: 'server.startup', startedAt: 1000, durationMs: 40_000, failed: false,
    }));
});

it('does not let an exporter acknowledge a refused local page error', async () => {
 const local = { ...createNoopObservabilityPort({}), reportError: vi.fn(() => false) };
 const port = { ...createNoopObservabilityPort({}), reportError: vi.fn(() => true) };
 const event = { kind: 'error', name: 'studio.render_crash', at: 1, screen: 'settings', errorCode: 'render_crash' } as const;
 expect(await keepPageError({ port, local, event })).toBe(false);
 expect(local.reportError).toHaveBeenCalledTimes(1);
 expect(port.reportError).toHaveBeenCalledTimes(1);
});
