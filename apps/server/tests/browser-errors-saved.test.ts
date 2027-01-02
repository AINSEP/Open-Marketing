/** What the page sends, through the page's own code and the server's own routes, as the local store holds it. */
import { createRequire } from 'node:module';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { captureEventSchema, type CaptureEvent } from '@open-marketing/contracts';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSampleStudioApi, instrumentStudioApi } from '../../studio/src/shared/api/index.js';
import { createStudioObservability, watchUncaughtErrors } from '../../studio/src/shared/observability/index.js';
import { handleObservabilityRequest } from '../src/inbound/observability.js';
import { keepPageError } from '../src/observability/errors.js';
import { createRecentEvents } from '../src/recent-events.js';
import { openRecorder, type TestRecorder } from './recorder.fixture.js';

/** The page runs in a window of its own; the server's modules need Node's. */
const { JSDOM } = createRequire(import.meta.url)('jsdom') as { JSDOM: new (html: string, options: { url: string }) => { window: Window & typeof globalThis } };
const host = new JSDOM('', { url: 'https://host.test/' }).window;
const window: Window = host;
afterAll(() => { host.close(); });
let recorder: TestRecorder;
beforeEach(async () => { recorder = await openRecorder(); });
afterEach(async () => { await recorder.close({}); });

/** The page's error watch and its API client, joined to the server's event route. `offline` loses that many sends. */
function page({ offline = 0 }: { offline?: number } = {}) {
    const { port } = recorder.observability;
    const events = createRecentEvents({}, { captured: ({ event }) => keepPageError({ port, local: recorder.local, event }) });
    let id = 0;
    const waiting: (() => void)[] = [];
    const runtime = { clock: { now: () => Date.now() }, ids: { next: () => 'page-' + String(++id) }, abort: () => new AbortController(),
        timers: { schedule: ({ callback }: { callback: () => void }) => waiting.push(callback), cancel() {}, wait: async () => {} } };
    const sends: string[] = [];
    const captureEvent = async ({ event }: { event: CaptureEvent }) => {
        sends.push(String((event as { eventId?: string }).eventId));
        if (sends.length <= offline) throw new TypeError('Failed to fetch');
        await events.capture({ event: captureEventSchema.parse(JSON.parse(JSON.stringify(event))) });
        return { ok: true as const, value: { status: 'recorded' as const } };
    };
    const { runtime: { track } } = instrumentStudioApi({ api: { ...createSampleStudioApi({ runtime }), captureEvent }, runtime, observability: createNoopObservabilityPort({}) });
    const stop = watchUncaughtErrors({ host: window, report: (error, { undelivered }) =>
        track({ name: 'studio.uncaught_error' }, { properties: { screen: 'campaigns', ...error }, undelivered }) });
    return { sends, stop, async settle() {
        for (let turn = 0; turn < 6; turn++) {
            await new Promise(resolve => setTimeout(resolve, 0));
            for (const callback of waiting.splice(0)) callback();
        }
    } };
}
const raise = ({ error }: { error: unknown }) => host.dispatchEvent(new host.ErrorEvent('error', { error, filename: 'https://host.test/assets/app.js', lineno: 3, colno: 7 }));

it('saves each error a page throws, whatever was thrown, with its place and masked message', async () => {
    const studio = page();
    raise({ error: Object.assign(new TypeError('no user person@example.test'), { stack: '' }) });
    host.dispatchEvent(Object.assign(new host.Event('unhandledrejection'), { reason: 'save refused for person@example.test' }));
    await studio.settle();
    studio.stop();
    const rows = await recorder.errors({});
    expect(rows.map(row => [row.operation, row.origin, row.message, row.attributes])).toEqual([
        ['studio.uncaught_error', 'page', 'campaigns: no user [REDACTED:email]', { 'om.error': 'TypeError', 'om.code': 'uncaught_error', 'om.screen': 'campaigns', 'om.location': 'app.js:3:7' }],
        ['studio.uncaught_error', 'page', 'campaigns: save refused for [REDACTED:email]', { 'om.error': 'Error', 'om.code': 'unhandled_rejection', 'om.screen': 'campaigns' }],
    ]);
});

it('saves an error once when the server was away for its first two sends', async () => {
    const studio = page({ offline: 2 });
    const error = new RangeError('list too long');
    raise({ error });
    await studio.settle();
    raise({ error });
    await studio.settle();
    studio.stop();
    expect(studio.sends).toEqual(['page-1', 'page-1', 'page-1']);
    expect(await recorder.errors({})).toHaveLength(1);
});

it('saves an error that comes back after every send of its first report was lost', async () => {
    const now = vi.spyOn(host.performance, 'now').mockReturnValue(0);
    try {
        const studio = page({ offline: 3 });
        raise({ error: new RangeError('list too long') });
        await studio.settle();
        now.mockReturnValue(1000);
        raise({ error: new RangeError('list too long') });
        await studio.settle();
        studio.stop();
    } finally { now.mockRestore(); }
    expect((await recorder.errors({})).map(row => row.message)).toEqual(['campaigns: list too long']);
});

it('saves the calls, the page and the lost reports of a batch the page sends', async () => {
    const deliveries: Promise<Response>[] = [];
    const observability = createStudioObservability({ host: window, url: 'http://localhost/api/observability/browser-spans', send: (_url, init) => {
        const delivery = deliver(init);
        deliveries.push(delivery);
        return delivery;
    } });
    async function deliver(init?: RequestInit) {
        const response = await handleObservabilityRequest({ services: { observability: recorder.observability.service }, request: { method: 'POST',
            path: '/api/observability/browser-spans', headers: {}, readBody: async () => ({ ok: true, value: JSON.parse(String(init?.body)) }) } as never });
        return new Response(JSON.stringify(response!.body), { status: response!.status });
    }
    const opened = observability.openPage({ page: 'reports', startedAt: observability.now() }, { documentLoad: true });
    const call = observability.trackOutboundCall({ method: 'GET', url: 'http://localhost/api/status?query=private' });
    call.end({ statusCode: 503 });
    for (const name of ['capture.dropped', 'capture.capacity', 'invented.metric']) observability.metric({ name, value: 1 }, { kind: 'counter' });
    observability.metric({ name: 'lcpMs', value: 40 });
    opened.end({ outcome: 'ok', endedAt: observability.now() });
    observability.flush();
    await Promise.all(deliveries);
    const spans = await recorder.query({ sql: 'SELECT name, outcome, failed, attributes FROM spans ORDER BY name, rowid' });
    expect(spans.map(row => [row.name, row.outcome, row.failed, (row.attributes as Record<string, unknown>)['om.label']])).toEqual([
        ['api.call', 'error', 1, 'GET\u00b7/api/status'], ['page.open', 'ok', 0, 'reports'],
        ['studio.dropped', 'ok', 0, 'capture.capacity'], ['studio.dropped', 'ok', 0, 'capture.dropped'],
    ]);
    expect(JSON.stringify(spans)).not.toContain('private');
});
