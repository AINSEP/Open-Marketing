import type { ObservabilityReader, ObservabilityRoute } from '@jini-ai/core/contracts/observability-module';
import type { TraceClearRequest, TraceClearResult } from '@jini-ai/core/contracts/observability';
import { mountObservabilityRoutes } from '@jini-ai/observability/routes';
import type { TraceReader } from './reader.js';
import type { HttpRequest, HttpResponse } from '../ports.js';

const prefix = '/api/observability/data';
type ClearTrace = (request: TraceClearRequest) => Promise<TraceClearResult>;

/** This adapter is reached through owner ingress. Only the read routes and Jini's clear route enter this table. */
export function bindDiagnosticReads({ reader }: { reader: ObservabilityReader }, { clear, commits }: { clear?: ClearTrace; commits?: TraceReader['commits'] } = {}) {
    const routes = new Map<string, ObservabilityRoute>();
    mountObservabilityRoutes({ reader, host: { mount(route) {
        if (route.access === 'read' && route.method === 'GET') routes.set('GET ' + prefix + route.path, route);
        if (route.method === 'POST' && route.path === '/clear') routes.set('POST ' + prefix + route.path, route);
    } } }, { ...(clear && { clear }) });
    return async ({ request }: { request: HttpRequest }): Promise<HttpResponse | undefined> => {
        if (commits && request.method === 'GET' && request.path === prefix + '/commits')
            return { status: 200, body: commits(), headers: { 'cache-control': 'no-store' } };
        const route = routes.get(request.method + ' ' + request.path);
        if (!route) return;
        const refused = unusableReleasePair({ request });
        if (refused) return refused;
        const response = await route.handler({ request: await toFetchRequest({ request }), params: {} });
        // The server build's type libraries do not make Headers iterable, so copy it entry by entry.
        const headers: Record<string, string> = {};
        response.headers.forEach((value, name) => { headers[name] = value; });
        return { status: response.status, body: await response.json(), headers: { ...headers, 'cache-control': 'no-store' } };
    };
}

/** Jini answers these with its own error codes. */
function unusableReleasePair({ request }: { request: HttpRequest }): HttpResponse | undefined {
    if (request.path !== prefix + '/versions/comparison') return;
    const { baseline, candidate } = request.query ?? {};
    if (baseline && candidate && baseline !== candidate) return;
    return { status: 400, headers: { 'cache-control': 'no-store' },
        body: { error: { code: 'invalid_input', message: 'Enter two different app versions to compare.' } } };
}

async function toFetchRequest({ request }: { request: HttpRequest }): Promise<Request> {
    const url = new URL(request.path, 'http://localhost');
    url.search = new URLSearchParams(request.query).toString();
    const signal = request.signal ?? null;
    if (request.method !== 'POST') return new Request(url, { signal });
    const body = request.readBody ? await request.readBody({}) : { ok: true as const, value: request.body };
    const type = request.headers?.['content-type'] ?? '';
    // An unreadable body is passed on as empty text, which the route refuses.
    return new Request(url, { method: 'POST', signal, headers: { 'content-type': type }, body: body.ok ? JSON.stringify(body.value) : '' });
}
