import { createNoopObservabilityPort, type ObservabilityPort } from '@jini-ai/core/contracts/observability';
import type { HttpClientPort } from '@jini-ai/core/primitives';
import { createTracker } from '@jini-ai/diagnostics/observability/node';
import { describe, expect, it, vi } from 'vitest';
import { createOAuthHttp } from '../src/composition/serve.js';
import { createWebReader } from '../src/composition/web-reader.js';
import { noteClaims, timedJob } from '../src/observability/jobs.js';
import { createOutboundTiming } from '../src/observability/outbound.js';
import { createTiming } from '../src/observability/timing.js';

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
        const input = { context: {}, job: { operationId: 'operation' }, lease: { attempts: 3, availableAt: 900 } } as unknown as
            Parameters<NonNullable<typeof claims.dispatcher.dispatchClaim>>[0];
        await claims.dispatcher.dispatchClaim!(input);
        await handler.handle(input);
        await handler.handle({ context: input.context, job: { ...input.job, operationId: 'unclaimed' } });
        expect(seen).toEqual([
            expect.objectContaining({ 'om.label': 'fixture.job', 'om.job.wait_ms': 100, 'om.job.attempt': 3, 'om.job.retries': 2 }),
            expect.not.objectContaining({ 'om.job.attempt': expect.anything() }),
        ]);
    });
});
