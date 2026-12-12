import { createNodeListener } from '@jini-ai/http-kit/node-listener';
import { appErrorSchema, type AppError } from '@open-marketing/contracts';
import { expect, it, vi } from 'vitest';
import { createNodeHttpListener } from '../src/inbound/http.js';
import type { HttpResponse } from '../src/ports.js';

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
    { name: 'typed failure', outcome: '502', status: 502, error: typedError,
        respond: (): HttpResponse => ({ status: 502, body: { ok: false, error: typedError } }) },
    { name: 'catch-all', outcome: 'unavailable', status: 503,
        error: { code: 'unavailable', message: 'HTTP request unavailable', retryable: false },
        respond: (): HttpResponse => { throw new Error('Fixture private exception'); } },
])('stamps the trace on the $name and observes the request once', async ({ status, error, outcome, respond }) => {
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
        expect(observe).toHaveBeenCalledExactlyOnceWith({ operation: 'server.http.request', outcome, traceId, correlationId: 'fixture-correlation' });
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

it('stamps the request trace on the application overload response', async () => {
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
        const target = listener.origin({}) + '/fixture';
        const signal = AbortSignal.timeout(3000);
        held = Promise.all(Array.from({ length: 64 }, () => fetch(target, { signal })));
        await Promise.race([admitted.promise, held]);
        const response = await fetch(target, { headers, signal });
        expect(response.status).toBe(503);
        expect(response.headers.get('retry-after')).toBe('1');
        expect(await response.json()).toMatchObject({ ok: false, error: { code: 'limit_exceeded', incidentId: traceId } });
        expect(observe).toHaveBeenCalledExactlyOnceWith({ operation: 'server.http.request', outcome: '503', traceId, correlationId: 'fixture-correlation' });
        expect(handle).toHaveBeenCalledTimes(64);
    } finally {
        release.resolve();
        await held?.catch(() => {});
        await listener.stop({});
    }
});
