import type { ObservabilityReader, ObservabilityRoute } from '@jini-ai/core/contracts/observability-module';
import { mountObservabilityRoutes } from '@jini-ai/observability/routes';
import type { HttpRequest, HttpResponse } from '../ports.js';

const prefix = '/api/observability/data';

/** This adapter is reached through owner ingress. Only read routes may enter this table. */
export function bindDiagnosticReads({ reader }: { reader: ObservabilityReader }) {
    const routes = new Map<string, ObservabilityRoute>();
    mountObservabilityRoutes({ reader, host: { mount(route) {
        if (route.access === 'read' && route.method === 'GET') routes.set(prefix + route.path, route);
    } } });
    return async ({ request }: { request: HttpRequest }): Promise<HttpResponse | undefined> => {
        const route = routes.get(request.path);
        if (!route || request.method !== 'GET') return;
        const url = new URL(request.path, 'http://localhost');
        url.search = new URLSearchParams(request.query).toString();
        const response = await route.handler({ request: new Request(url, { signal: request.signal ?? null }), params: {} });
        return { status: response.status, body: await response.json(),
            headers: { ...Object.fromEntries(response.headers), 'cache-control': 'no-store' } };
    };
}
