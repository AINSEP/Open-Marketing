import { createNoopObservabilityPort, type ObservabilityPort } from '@jini-ai/core/contracts/observability';
import type { HttpClientPort } from '@jini-ai/core/primitives';
import { createTracker } from '@jini-ai/diagnostics/observability/node';
import type { JobRepoPort } from '@open-marketing/jobs';
import { describe, expect, it, vi } from 'vitest';
import { createOAuthHttp } from '../src/composition/serve.js';
import { createWebReader } from '../src/composition/web-reader.js';
import { noteClaims, timedJob } from '../src/observability/jobs.js';
import { createOutboundTiming } from '../src/observability/outbound.js';
import { createTiming, type Timing } from '../src/observability/timing.js';

function answering() {
    const urls: string[] = [];
    const client: HttpClientPort = { async send({ request }) {
        urls.push(request.url);
        return { status: 200, headers: { 'content-type': 'text/plain' }, bodyText: 'fixture' };
    } };
    return { urls, client };
}

describe('outbound call timing', () => {
    it('times the guarded client once the trace store is bound', async () => {
        const ends: unknown[] = [];
        const trackOutboundCall = vi.fn<ObservabilityPort['trackOutboundCall']>(() => ({ run: work => work(), end: outcome => { ends.push(outcome); } }));
        const outbound = createOutboundTiming();
        const { client, urls } = answering();
        const timed = outbound.wrapClient({ client });
        const request = { method: 'GET' as const, url: 'https://fixture.example/path', headers: {}, timeoutMs: 100 };
        await timed.send({ request });
        expect(trackOutboundCall).not.toHaveBeenCalled();
        outbound.bind({ port: { ...createNoopObservabilityPort({}), trackOutboundCall } });
        await timed.send({ request });
        expect(urls).toHaveLength(2);
        expect(trackOutboundCall).toHaveBeenCalledWith({ method: 'GET', url: request.url });
        expect(ends).toEqual([{ statusCode: 200 }]);
    });

    it('sends sign-in, token exchange and page reading through the timed client', async () => {
        const { client, urls } = answering();
        const http = createOAuthHttp({}, { timed: () => client });
        await http.fetchFn({ url: 'https://fixture.example/token' }, { method: 'POST', body: 'grant_type=fixture' });
        await http.pluginExchangeGet({ url: 'https://fixture.example/exchange' }, { method: 'GET' });
        const web = createWebReader({ loadSearch: async () => ({}) }, { timed: () => client });
        await web.fetchPage({ page: { url: 'https://fixture.example/page' }, workspaceId: 'workspace' });
        expect(urls).toEqual(expect.arrayContaining(['https://fixture.example/token', 'https://fixture.example/exchange', 'https://fixture.example/page']));
    });
});

describe('job timing', () => {
    it('records how long a claimed job was due, its try and its retries', async () => {
        const seen: unknown[] = [];
        const port: ObservabilityPort = { ...createNoopObservabilityPort({}), trackOperation: input => {
            seen.push(input.attributes);
            return { run: work => work(), end() {} };
        } };
        const timing = createTiming({ tracker: createTracker({ observability: port }), port });
        const claims = noteClaims({ clock: { now: () => 1000 }, dispatcher: {
            dispatch: async () => ({ ok: true, value: { kind: 'completed', state: 'succeeded', jobId: 'job' } }),
        } });
        const handler = timedJob({ name: 'fixture.job', handler: { handle: async () => ({ kind: 'success' }) } },
            { job: timing.job, claimOf: claims.claimOf });
        const input = { context: { traceId: 'caller-trace' }, job: { operationId: 'operation' }, lease: { attempts: 3, availableAt: 900 } } as unknown as
            Parameters<NonNullable<typeof claims.dispatcher.dispatchClaim>>[0];
        await claims.dispatcher.dispatchClaim!(input);
        await handler.handle(input);
        await handler.handle({ context: input.context, job: { ...input.job, operationId: 'unclaimed' } });
        await timing.request({ request: { method: 'POST', path: '/api/campaigns', headers: { 'x-trace-id': 'caller-trace' } },
            run: async () => ({ status: 200, body: {} }) });
        expect(seen).toEqual([
            expect.objectContaining({ 'om.label': 'fixture.job', 'om.job.wait_ms': 100, 'om.job.attempt': 3, 'om.job.retries': 2,
                'om.trace_id': 'caller-trace' }),
            expect.not.objectContaining({ 'om.job.attempt': expect.anything() }),
            expect.objectContaining({ 'om.trace_id': 'caller-trace' }),
        ]);
    });

    it.each([['failed', true], ['reconcile', true], ['succeeded', false], ['deferred', false]] as const)('reads a claim its handler settled as %s', async (state, failed) => {
        const spans: unknown[] = [];
        const job: Timing['job'] = async input => {
            const result = await input.run();
            spans.push(input.failed({ result }));
            return result;
        };
        const claims = noteClaims({ clock: { now: () => 1000 }, dispatcher: {
            dispatch: async () => ({ ok: true, value: { kind: 'completed', state: 'succeeded', jobId: 'job' } }),
        } });
        const outbox = claims.noteOutbox({ outbox: { complete: async () => true } as unknown as JobRepoPort['outbox'] });
        const fence = { id: 'job', tenantId: 'tenant', token: 'lease', now: 1000 };
        const completion = state === 'deferred' ? { state, until: 2000 } : { state };
        const handler = timedJob({ name: 'fixture.job', handler: { handle: async () => ({ kind: 'success' }),
            handleClaim: async () => ({ ok: true, value: await outbox.complete(fence, completion) }) } }, { job, claimOf: claims.claimOf });
        const claim = { context: {}, job: { operationId: 'operation' }, lease: { id: 'job', attempts: 1, availableAt: 900 } } as unknown as
            Parameters<NonNullable<typeof handler.handleClaim>>[0];
        await claims.dispatcher.dispatchClaim!(claim as Parameters<NonNullable<typeof claims.dispatcher.dispatchClaim>>[0]);
        await handler.handleClaim!(claim);
        expect(spans).toEqual([failed]);
    });
});
