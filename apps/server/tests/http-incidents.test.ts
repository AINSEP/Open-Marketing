import type { ObserverPort } from '@open-marketing/contracts';
import { createNodeListener } from '@jini-ai/http-kit/node-listener';
import { appErrorSchema, type AppError } from '@open-marketing/contracts';
import { expect, it, vi } from 'vitest';
import { createNodeHttpListener } from '../src/inbound/http.js';
import type { HttpRequest, HttpResponse } from '../src/ports.js';

const traceId = 'fixture-trace';
const typedError: AppError = { code: 'protocol_mismatch', message: 'Fixture upstream returned an invalid receipt',
    retryable: true, retryAfterSeconds: 7 };
const headers = { 'x-trace-id': traceId, 'x-correlation-id': 'fixture-correlation', 'x-request-id': 'fixture-request' };

function listenerFixture() {
    const observe = vi.fn();
    const listener = createNodeHttpListener({ host: '127.0.0.1', port: 0, ids: { next: () => 'fixture-generated' },
        observer: { observe }, effects: { createNodeListener, schedule: () => () => {} } });
    return { listener, observe };
}

it.each([
    { name: 'typed failure', cause: undefined, outcome: '502', status: 502, error: typedError,
        respond: (): HttpResponse => ({ status: 502, body: { ok: false, error: typedError } }) },
    { name: 'catch-all', cause: 'TypeError EACCES', outcome: 'unavailable.dispatch', status: 503,
        error: { code: 'unavailable', message: 'HTTP request unavailable', retryable: false },
        respond: (): HttpResponse => { throw Object.assign(new TypeError('Fixture private exception'), { code: 'EACCES' }); } },
])('stamps the trace on the $name and observes the request once', async ({ status, error, outcome, respond, cause }) => {
    const { listener, observe } = listenerFixture();
    try {
        expect((await listener.start({ handle: async () => respond() })).ok).toBe(true);
        const response = await fetch(listener.origin({}) + '/fixture', { headers });
        expect(response.status).toBe(status);
        expect(response.headers.get('x-request-id')).toBe('fixture-request');
        const body = await response.json();
        expect(body).toEqual({ ok: false, error: { ...error, incidentId: traceId } });
        expect(appErrorSchema.safeParse(body.error).success).toBe(true);
        expect(response.headers.get('x-incident-id')).toBe(traceId);
        // A 5xx line always says which route failed and why: the thrown class, or the reply's error code.
        expect(observe).toHaveBeenCalledExactlyOnceWith({ operation: 'server.http.request', classification: 'error', outcome, traceId, correlationId: 'fixture-correlation',
            vendorMessage: cause ?? error.code, http: { route: 'GET /:studioAsset' } });
    } finally { await listener.stop({}); }
});

it('correlates raw 5xx replies while preserving the wire body and excludes 4xx replies', async () => {
    const { listener } = listenerFixture();
    try {
        expect((await listener.start({ handle: async ({ path }) => path === '/raw'
            ? { status: 503, body: 'Fixture unavailable', contentType: 'text/plain' }
            : { status: 409, body: { ok: false, error: { ...typedError, code: 'conflict' } } } })).ok).toBe(true);
        const raw = await fetch(listener.origin({}) + '/raw', { headers });
        expect(raw.status).toBe(503);
        expect(raw.headers.get('x-incident-id')).toBe(traceId);
        expect(await raw.text()).toBe('Fixture unavailable');
        const rejected = await fetch(listener.origin({}) + '/conflict', { headers });
        expect(rejected.status).toBe(409);
        expect(rejected.headers.get('x-incident-id')).toBeNull();
        expect(await rejected.json()).toEqual({ ok: false, error: { ...typedError, code: 'conflict' } });
    } finally { await listener.stop({}); }
});

it('logs the routes and traces holding slots when a tool call is refused for application overload', async () => {
    const { listener, observe } = listenerFixture();
    const admitted = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const handle = vi.fn(async (): Promise<HttpResponse> => {
        if (handle.mock.calls.length === 64) admitted.resolve();
        await release.promise;
        return { status: 200, body: { ok: true, value: null } };
    });
    let held: Promise<Response[]> | undefined;
    try {
        expect((await listener.start({ handle })).ok).toBe(true);
        const origin = listener.origin({});
        const signal = AbortSignal.timeout(3000);
        held = Promise.all(Array.from({ length: 64 }, (_, index) => fetch(origin + '/health?private=fixture', {
            headers: { 'x-trace-id': 'held-' + index }, signal,
        })));
        await Promise.race([admitted.promise, held]);
        const response = await fetch(origin + '/api/tools/call', {
            method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: '{}', signal,
        });
        expect(response.status).toBe(503);
        expect(response.headers.get('retry-after')).toBe('1');
        expect(await response.json()).toMatchObject({ ok: false, error: { code: 'limit_exceeded', incidentId: traceId } });
        expect(observe).toHaveBeenCalledExactlyOnceWith({ operation: 'server.http.request', classification: 'limited', outcome: 'unavailable.overloaded', traceId,
            correlationId: 'fixture-correlation', http: { route: 'POST /api/tools/call', slots: expect.arrayContaining(
                Array.from({ length: 64 }, (_, index) => ({ route: 'GET /health', traceId: 'held-' + index, phase: 'handler' })),
            ) } });
        expect(handle).toHaveBeenCalledTimes(64);
    } finally {
        release.resolve();
        await held?.catch(() => { /* The test deliberately interrupts this request before teardown. */ });
        await listener.stop({});
    }
});

it('restores the full request capacity when stream clients disconnect before cleanup completes', async () => {
    const { listener, observe } = listenerFixture();
    const dispatchSettled = Promise.withResolvers<void>();
    observe.mockImplementation(({ traceId }) => { if (traceId === 'settled-stream') dispatchSettled.resolve(); });
    const streams = new Map(['/first', '/second', '/third'].map(path => [path, {
        started: Promise.withResolvers<AbortSignal | undefined>(), respond: Promise.withResolvers<void>(),
        cancelling: Promise.withResolvers<void>(), finishCleanup: Promise.withResolvers<void>(),
    }]));
    const endProbes = Promise.withResolvers<void>();
    const stopProbes = new AbortController();
    const event = new TextEncoder().encode('data: fixture\n\n');
    async function handle({ path, signal }: HttpRequest): Promise<HttpResponse> {
        const delayed = streams.get(path);
        delayed?.started.resolve(signal);
        await delayed?.respond.promise;
        return { status: 200, contentType: 'text/event-stream', body: null, stream: {
            chunks: { async *[Symbol.asyncIterator]() { yield event; await endProbes.promise; } },
            async cancel() { delayed?.cancelling.resolve(); await delayed?.finishCleanup.promise; },
        } };
    }
    try {
        expect((await listener.start({ handle })).ok).toBe(true);
        const origin = listener.origin({});
        const timeout = AbortSignal.timeout(3000);
        for (const [path, delayed] of streams) {
            const client = new AbortController();
            const request = fetch(origin + path, { headers: { 'x-trace-id': path === '/first' ? 'settled-stream' : 'pending-stream' },
                signal: AbortSignal.any([client.signal, timeout]) });
            const serverSignal = await Promise.race([delayed.started.promise, request.then(() => { throw new Error('Expected a pending stream'); })]);
            expect(serverSignal).toBeInstanceOf(AbortSignal);
            const disconnected = new Promise<void>(resolve => serverSignal!.addEventListener('abort', () => resolve(), { once: true }));
            client.abort();
            await expect(request).rejects.toMatchObject({ name: 'AbortError' });
            await disconnected;
            delayed.respond.resolve();
            await delayed.cancelling.promise;
        }
        streams.get('/first')!.finishCleanup.resolve();
        await dispatchSettled.promise;
        const signal = AbortSignal.any([stopProbes.signal, timeout]);
        const responses = await Promise.all(Array.from({ length: 64 }, () => fetch(origin + '/probe', { signal })));
        expect(responses.map(response => response.status)).toEqual(Array<number>(64).fill(200));
        const overload = await fetch(origin + '/probe', { signal });
        expect(overload.status).toBe(503);
        expect(await overload.json()).toMatchObject({ ok: false, error: { code: 'limit_exceeded' } });
    } finally {
        stopProbes.abort();
        endProbes.resolve();
        for (const delayed of streams.values()) { delayed.respond.resolve(); delayed.finishCleanup.resolve(); }
        await listener.stop({});
    }
}, 5000);

/** Jini keeps a slot until the handler settles, even after the client left. OM frees its own 64-slot gate on
 * disconnect, so handlers that never settle fill Jini's 128 slots and Jini then answers 503 without calling OM. */
it('logs who holds the listener slots before abandoned handlers make every later request 503', async () => {
    const { listener, observe } = listenerFixture();
    const never = Promise.withResolvers<HttpResponse>();
    let admitted = 0, abandoned = 0;
    // Registered after OM's own disconnect listener, so the 64-slot gate has been freed by the time it counts.
    const handle = async ({ signal }: HttpRequest): Promise<HttpResponse> => {
        admitted += 1;
        signal?.addEventListener('abort', () => { abandoned += 1; }, { once: true });
        return never.promise;
    };
    const full = () => observe.mock.calls.map(([event]) => event).filter(event => event.outcome === 'unavailable.listener-full');
    try {
        expect((await listener.start({ handle })).ok).toBe(true);
        const origin = listener.origin({});
        for (let batch = 0; batch < 2; batch += 1) {
            const client = new AbortController();
            const sent = Array.from({ length: 64 }, (_, index) => fetch(origin + '/api/tools/call', {
                method: 'POST', body: '{}', signal: client.signal,
                headers: { 'content-type': 'application/json', 'x-trace-id': 'gone-' + batch + '-' + index },
            }).catch(() => { /* The client gives up on purpose. */ return undefined; }));
            await vi.waitFor(() => expect(admitted).toBe(64 * (batch + 1)));
            expect(full()).toHaveLength(batch);
            client.abort();
            await Promise.all(sent);
            await vi.waitFor(() => expect(abandoned).toBe(64 * (batch + 1)));
        }
        const [event] = full();
        expect(event?.http?.slots).toHaveLength(128);
        expect(event?.http?.slots).toEqual(expect.arrayContaining([
            { route: 'POST /api/tools/call', traceId: 'gone-0-0', phase: 'handler' },
            { route: 'POST /api/tools/call', traceId: 'gone-1-63', phase: 'handler' },
        ]));
        const refused = await fetch(origin + '/health', { signal: AbortSignal.timeout(3000) });
        expect(refused.status).toBe(503);
        expect(admitted).toBe(128);
    } finally {
        never.resolve({ status: 200, body: {} });
        await listener.stop({});
    }
});

it('diagnostic regression stamps the active W3C request trace', async () => {
    const { listener } = listenerFixture();
    const id = 'a'.repeat(32);
    try {
        await listener.start({ handle: async () => ({ status: 503, body: { ok: false, error: typedError } }) });
        const reply = await fetch(listener.origin({}) + '/fixture', { headers: { ...headers, traceparent: '00-' + id + '-1234567890abcdef-01' } });
        expect(reply.headers.get('x-incident-id')).toBe(id);
        expect(await reply.json()).toMatchObject({ error: { incidentId: id } });
    } finally { await listener.stop({}); }
});

it('keeps the bind and asset causes outside the response', async () => {
    const fs = await import('node:fs/promises');
    const { serveStudioAsset } = await import('../src/inbound/http.js');
    const first = listenerFixture().listener;
    const saved: object[] = [];
    const observer: ObserverPort = { observe(event) { saved.push(event); throw Error('offline'); } };
    const handle = async () => ({ status: 200, body: {} });
    await first.start({ handle });
    const second = createNodeHttpListener({ host: '127.0.0.1', port: 0, preferredPort: Number(new URL(first.origin({})!).port),
        ids: { next: () => traceId }, observer, effects: { createNodeListener, schedule: () => () => {} } });
    try {
        expect(await second.start({ handle })).toMatchObject({ ok: true });
        const asset = await serveStudioAsset({ fs, studioRoot: process.cwd(), request: { method: 'GET', path: '/fixture-key.js' },
            observer, context: { traceId, correlationId: traceId } });
        expect(asset).toMatchObject({ status: 404, body: { error: { message: 'Asset not found' } } });
        expect(saved).toMatchObject([{ vendorMessage: 'Error EADDRINUSE' }, { vendorMessage: 'Error ENOENT' }]);
        expect(JSON.stringify(saved)).not.toContain('fixture-key');
    } finally { await second.stop({}); await first.stop({}); }
});

it('keeps a wrapped filesystem cause without its path', async () => {
    const { observeFailureCause } = await import('../src/failure-detail.js');
    const fs = await import('node:fs/promises');
    const saved: object[] = [];
    try { await fs.readFile('fixture-private-key'); }
    catch (cause) {
        observeFailureCause({ observer: { observe(event) { saved.push(event); } }, context: { traceId, correlationId: traceId },
            operation: 'fixture', error: new Error('private-message', { cause }) }, { classOnly: true });
    }
    expect(saved).toMatchObject([{ vendorMessage: 'Error <- Error ENOENT' }]);
    expect(JSON.stringify(saved)).not.toMatch(/private-message|fixture-private-key/);
});

it('classifies refused, limited, cancelled and failed replies separately in the saved request log', async () => {
    const { listener, observe } = listenerFixture();
    const replies = [
        { status: 403, code: 'forbidden', classification: 'refused' },
        { status: 429, code: 'limit_exceeded', classification: 'limited' },
        { status: 409, code: 'cancelled', classification: 'cancelled' },
        { status: 503, code: 'unavailable', classification: 'error' },
    ];
    let index = 0;
    try {
        await listener.start({ async handle() {
            const { status, code } = replies[index++]!;
            return { status, body: { ok: false, error: { code, message: 'fixture-key', retryable: false } } };
        } });
        for (const { status } of replies) expect((await fetch(listener.origin({}) + '/fixture', { headers })).status).toBe(status);
        expect(observe.mock.calls.map(([event]) => event.classification)).toEqual(replies.map(row => row.classification));
        expect(JSON.stringify(observe.mock.calls)).not.toContain('fixture-key');
    } finally { await listener.stop({}); }
});
