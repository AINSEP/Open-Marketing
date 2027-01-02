/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from 'vitest';
import { browserSpanBatchSchema, type BrowserSpan } from '@open-marketing/contracts';
import { createStudioObservability, startBrowserTelemetry, tracedFetch } from '../src/shared/observability/index.js';
import { watchWebVitals } from '../src/shared/observability/web-vitals.js';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });

/** Records every batch and checks it against the wire schema the server enforces. */
function setup() {
  const spans: BrowserSpan[] = [];
  const send = vi.fn(async (_url: unknown, init?: RequestInit) => {
    spans.push(...browserSpanBatchSchema.parse(JSON.parse(String(init?.body))).spans);
    return new Response('{}');
  });
  const observability = createStudioObservability({ host: window, send: send as typeof fetch, url: 'http://localhost/spans' });
  return { spans, send, observability };
}

it('times an API call, sends its own traceparent and never a query', async () => {
  const { spans, send, observability } = setup();
  let header = '';
  const app = vi.fn(async (_url: unknown, init?: RequestInit) => { header = new Headers(init?.headers).get('traceparent')!; return new Response('', { status: 503 }); });
  const traced = tracedFetch({ send: app as typeof fetch, base: 'http://localhost/', observability });
  await traced('http://localhost/api/campaigns?query=private', { headers: { 'x-trace-id': 'kept' } });
  observability.flush();
  expect(spans).toMatchObject([{ name: 'api.call', label: 'GET /api/campaigns', outcome: 'error', traceparent: header }]);
  expect(new Headers(app.mock.calls[0]![1]?.headers).get('x-trace-id')).toBe('kept');
  expect(send.mock.calls[0]![1]).toMatchObject({ keepalive: true });
});

it('puts calls made while a page opens into the page trace', async () => {
  const { spans, observability } = setup();
  const traced = tracedFetch({ send: (async () => new Response('')) as typeof fetch, base: 'http://localhost/', observability });
  const page = observability.openPage({ page: 'reports', startedAt: observability.now() }, { documentLoad: true });
  const call = traced('/api/reports');
  expect(page.pending()).toBe(1);
  await call;
  expect(page.pending()).toBe(0);
  observability.metric({ name: 'lcpMs', value: 40 });
  page.end({ outcome: 'ok', endedAt: observability.now() });
  observability.flush();
  const opened = spans.find(span => span.name === 'page.open')!;
  const api = spans.find(span => span.name === 'api.call')!;
  expect(opened).toMatchObject({ label: 'reports', vitals: { lcpMs: 40 } });
  expect(api.traceparent.split('-')[1]).toBe(opened.traceparent.split('-')[1]);
  expect(api.parentSpanId).toBe(opened.traceparent.split('-')[2]);
});

it('sends one batch at a time while the page stays, settling each answer and without keepalive', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal('requestIdleCallback', undefined);
  let answer: (value: Response) => void = () => undefined;
  const send = vi.fn((_url: unknown, _init?: RequestInit) => new Promise<Response>(resolve => { answer = resolve; }));
  const observability = createStudioObservability({ host: window, send: send as typeof fetch, url: 'http://localhost/spans' });
  const call = () => observability.trackOutboundCall({ method: 'GET', url: 'http://localhost/api/item' }).end({ statusCode: 200 });
  call();
  vi.advanceTimersByTime(1000);
  call();
  vi.advanceTimersByTime(60_000);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]![1]).not.toHaveProperty('keepalive');
  const first = new Response('{}');
  answer(first);
  await vi.advanceTimersByTimeAsync(1000);
  expect(first.bodyUsed).toBe(true);
  expect(send).toHaveBeenCalledTimes(2);
});

it('cancels an unused telemetry response instead of waiting for its body', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal('requestIdleCallback', undefined);
  const cancel = vi.fn();
  const send = vi.fn(async () => new Response(new ReadableStream({ cancel })));
  const observability = createStudioObservability({ host: window, send, url: 'http://localhost/spans' });
  const track = () => observability.trackOutboundCall({ method: 'GET', url: 'http://localhost/api/item' }).end({ statusCode: 200 });
  track();
  await vi.advanceTimersByTimeAsync(1000);
  track();
  await vi.advanceTimersByTimeAsync(1000);
  expect(cancel).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledTimes(2);
});

it('keeps at most 500 spans, dropping the oldest, and survives a failing send', async () => {
  const bodies: string[] = [];
  const observability = createStudioObservability({ host: window, url: 'http://localhost/spans',
    send: (async (_url: unknown, init?: RequestInit) => { bodies.push(String(init?.body)); throw new Error('offline'); }) as typeof fetch });
  for (let index = 0; index < 600; index++) observability.trackOutboundCall({ method: 'GET', url: 'http://localhost/api/item' + index }).end({ statusCode: 200 });
  expect(() => observability.flush()).not.toThrow();
  const labels = bodies.flatMap(body => (JSON.parse(body) as { spans: BrowserSpan[] }).spans.map(span => span.label));
  expect(labels).toHaveLength(500);
  expect(labels[0]).toBe('GET /api/item100');
});

it('ends page.open when the content is drawn without aria-busy, once per page', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  const { spans, observability } = setup();
  let page = 'workspaces';
  let listener: () => void = () => undefined;
  document.body.innerHTML = '<main><div class="content"><div aria-busy="true"></div></div></main>';
  const stop = startBrowserTelemetry({ host: window, observability, selector: 'main .content',
    pages: { getSnapshot: () => page, subscribe: input => { listener = input.listener; return () => undefined; } } });
  vi.advanceTimersByTime(100);
  document.querySelector('.content')!.innerHTML = '<p role="alert">x</p>';
  vi.advanceTimersByTime(100);
  page = '/settings/brand';
  document.querySelector('.content')!.innerHTML = '<p></p>';
  listener();
  vi.advanceTimersByTime(100);
  stop();
  expect(spans.filter(span => span.name === 'page.open').map(span => [span.label, span.outcome]))
    .toEqual([['workspaces', 'error'], ['settings-brand', 'ok']]);
});

it('leaves the call exactly as it was, and never traces the spans call', async () => {
  const { observability } = setup();
  const answer = new Response('stream');
  const signal = new AbortController().signal;
  const app = vi.fn(async (_url: unknown, _init?: RequestInit) => answer);
  const traced = tracedFetch({ send: app as typeof fetch, base: 'http://localhost/', observability });
  const request = new Request('http://localhost/api/media', { method: 'POST', body: 'bytes', headers: { 'x-own': 'kept' } });
  await expect(traced(request, { signal })).resolves.toBe(answer);
  expect(app.mock.calls[0]![0]).toBe(request);
  expect(app.mock.calls[0]![1]?.signal).toBe(signal);
  expect(new Headers(app.mock.calls[0]![1]?.headers).get('x-own')).toBe('kept');
  expect([request.bodyUsed, answer.bodyUsed]).toEqual([false, false]);
  const init = { method: 'POST' };
  await traced('http://localhost/api/observability/browser-spans', init);
  expect(app.mock.calls[1]![1]).toBe(init);
  const failure = new TypeError('offline');
  app.mockRejectedValueOnce(failure);
  await expect(traced('/api/reports')).rejects.toBe(failure);
});

it('still sends the original call when tracing itself throws', async () => {
  const { observability } = setup();
  const answer = new Response('');
  const app = vi.fn(async (_url: unknown, _init?: RequestInit) => answer);
  const broken = { ...observability, trackOutboundCall: () => { throw new Error('broken'); } };
  const init = { method: 'DELETE' };
  await expect(tracedFetch({ send: app as typeof fetch, base: 'http://localhost/', observability: broken })('/api/x', init)).resolves.toBe(answer);
  const ending = { ...observability, trackOutboundCall: () => ({ run: () => { throw new Error('run'); }, end: () => { throw new Error('end'); } }) };
  await expect(tracedFetch({ send: app as typeof fetch, base: 'http://localhost/', observability: ending })('/api/x', init)).resolves.toBe(answer);
  expect(app.mock.calls.map(call => call[1])).toEqual([init, init]);
});

it('sends a finished page open after five seconds, and one left too early as aborted', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  const { spans, observability } = setup();
  let page = 'reports';
  let listener: () => void = () => undefined;
  document.body.innerHTML = '<main><div class="content" aria-busy="false"><p></p></div></main>';
  const stop = startBrowserTelemetry({ host: window, observability, selector: 'main .content',
    pages: { getSnapshot: () => page, subscribe: input => { listener = input.listener; return () => undefined; } } });
  vi.advanceTimersByTime(7000);
  expect(spans.map(span => span.label)).toEqual(['reports']);
  document.querySelector('.content')!.innerHTML = '<div aria-busy="true"></div>';
  page = 'office';
  listener();
  stop();
  expect(spans.at(-1)).toMatchObject({ label: 'office', outcome: 'aborted' });
});

it('records a timed out call as a timeout and a left one as aborted', () => {
  const { spans, observability } = setup();
  const end = (ended: { error: unknown }) => observability.trackOutboundCall({ method: 'GET', url: 'http://localhost/api/item' }).end(ended);
  end({ error: new DOMException('left', 'AbortError') });
  end({ error: new DOMException('slow', 'TimeoutError') });
  end({ error: 'timeout' });
  observability.flush();
  expect(spans.map(span => span.outcome)).toEqual(['aborted', 'timeout', 'timeout']);
});

it('gives load timings to the document load only and counts layout shift for each page on its own', () => {
  const observe = vi.fn();
  const Observer = vi.fn(function () { return { observe, disconnect() {} }; });
  // Each watcher makes one observer and starts it once, so both call lists share an order.
  const report = ({ type, entries }: { type: string; entries: object[] }) => {
    const index = observe.mock.calls.findIndex(([options]) => options.type === type);
    const take = (Observer.mock.calls as unknown[][])[index]![0] as PerformanceObserverCallback;
    take({ getEntries: () => entries } as unknown as PerformanceObserverEntryList, {} as PerformanceObserver);
  };
  const { spans, observability } = setup();
  const origin = window.performance.timeOrigin;
  watchWebVitals({ host: { PerformanceObserver: Observer, performance: { timeOrigin: origin } } as unknown as Window & typeof globalThis, observability });
  const shift = ({ value }: { value: number }) => report({ type: 'layout-shift', entries: [{ startTime: observability.now() - origin + 1, value, hadRecentInput: false }] });
  const load = observability.openPage({ page: 'reports', startedAt: Math.round(origin) }, { documentLoad: true });
  report({ type: 'largest-contentful-paint', entries: [{ startTime: 40 }] });
  shift({ value: 0.25 });
  load.end({ outcome: 'ok', endedAt: observability.now() });
  const next = observability.openPage({ page: 'office', startedAt: observability.now() });
  report({ type: 'largest-contentful-paint', entries: [{ startTime: 25_000 }] });
  shift({ value: 0.125 });
  next.end({ outcome: 'ok', endedAt: observability.now() });
  observability.flush();
  expect(spans.map(span => span.name === 'page.open' && span.vitals)).toEqual([{ lcpMs: 40, cls: 0.25 }, { cls: 0.125 }]);
});

it('records a fetch rejection with no reason as an error', async () => {
  const { spans, observability } = setup();
  const traced = tracedFetch({ send: async () => Promise.reject(undefined), base: 'http://localhost/', observability });
  await expect(traced('/api/status?token=private-key')).rejects.toBeUndefined();
  observability.flush();
  expect(spans).toMatchObject([{ name: 'api.call', outcome: 'error', label: 'GET /api/status' }]);
});

it('delivers a failed API operation and counts events dropped at capacity', async () => {
  const { createSampleStudioApi, instrumentStudioApi } = await import('../src/shared/api/index.js');
  const { testRuntime } = await import('./support/runtime.js');
  const { runtime } = testRuntime();
  const { spans, observability } = setup();
  const api = createSampleStudioApi({ runtime });
  const instrumented = instrumentStudioApi({ runtime, observability, api: { ...api,
    async snapshot() { throw Error('private-message fixture-key'); },
    captureEvent: () => new Promise(() => {}),
  } });
  for (let i = 0; i < 7; i++) instrumented.runtime.track({ name: 'screen.viewed' }, { properties: { screen: 'settings' } });
  await expect(instrumented.api.snapshot({})).rejects.toThrow('private-message');
  observability.flush();
  expect(spans).toContainEqual(expect.objectContaining({ name: 'studio.operation', label: 'api.snapshot', outcome: 'error' }));
  expect(spans).toContainEqual(expect.objectContaining({ name: 'studio.dropped', count: 3 }));
  expect(JSON.stringify(spans)).not.toMatch(/private-message|fixture-key/);
});

it('keeps refusals, limits, cancellations and faults distinct in delivered operations', async () => {
  const { createSampleStudioApi, instrumentStudioApi } = await import('../src/shared/api/index.js');
  const { testRuntime } = await import('./support/runtime.js');
  const { runtime } = testRuntime();
  const { spans, observability } = setup();
  const api = createSampleStudioApi({ runtime });
  for (const code of ['forbidden', 'limit_exceeded', 'cancelled', 'unavailable'] as const) {
    const result = { ok: false, error: { code, message: 'private-message', retryable: false } } as const;
    const bound = instrumentStudioApi({ runtime, observability, api: { ...api, async snapshot() { return result; } } });
    expect(await bound.api.snapshot({})).toBe(result);
  }
  observability.flush();
  expect(spans.map(span => span.outcome)).toEqual(['refused', 'limited', 'cancelled', 'error']);
  expect(JSON.stringify(spans)).not.toContain('private-message');
});

it('keeps lost reports of both kinds, and a page whose metrics hold a name the server does not know', () => {
  const { spans, observability } = setup();
  const page = observability.openPage({ page: 'reports', startedAt: observability.now() }, { documentLoad: true });
  observability.metric({ name: 'lcpMs', value: 40 });
  for (const name of ['capture.dropped', 'capture.dropped', 'capture.capacity', 'invented.metric', 'toString']) observability.metric({ name, value: 1 }, { kind: 'counter' });
  page.end({ outcome: 'ok', endedAt: observability.now() });
  observability.flush();
  expect(spans.filter(span => span.name === 'studio.dropped').map(span => [span.label, span.count])).toEqual([['capture.capacity', 1], ['capture.dropped', 2]]);
  expect(spans.filter(span => span.name === 'page.open')).toEqual([expect.objectContaining({ label: 'reports', vitals: { lcpMs: 40 } })]);
});
