import type { AppError } from '@open-marketing/contracts';
import type { HttpRequest, HttpResponse } from '../ports.js';
import { localFailure } from './local-auth.js';

/** Screens whose error state comes from an HTTP route rather than a tool, by their OM_FAULT name. */
const faultRoutes = [
    { name: 'http.approval', method: 'POST', path: /^\/api\/safety\/approvals\/[^/]+\/answer$/ },
    { name: 'http.modelCatalog', method: 'GET', path: /^\/api\/assistant\/settings$/ },
    { name: 'http.packageFiles', method: 'GET', path: /^\/api\/addons\/v1\/package-files$/ },
    // Holds the answer instead of failing it, so the screen's "still loading" state can be seen.
    { name: 'http.modelCatalogLoading', method: 'GET', path: /^\/api\/assistant\/settings$/, holdMs: 20_000 },
] as const;

function hold({ ms }: { ms: number }): Promise<void> {
    return new Promise(resolve => { setTimeout(resolve, ms); });
}

/** Answer a named route with its configured failure. OM_FAULT is read only in development and test,
 * so the map is absent otherwise and every request reaches the real handler.
 * @example withRouteFaults({ handle, faults: new Map([['http.approval', 'unavailable']]) }) */
export function withRouteFaults(required: {
    handle: (request: HttpRequest) => Promise<HttpResponse>;
    faults?: ReadonlyMap<string, AppError['code']>;
}, optional: { wait?: (required: { ms: number }) => Promise<void> } = {}): (request: HttpRequest) => Promise<HttpResponse> {
    const wait = optional.wait ?? hold;
    return async request => {
        const route = faultRoutes.find(item => item.method === request.method && item.path.test(request.path) && required.faults?.has(item.name));
        if (!route) return required.handle(request);
        if ('holdMs' in route) {
            await wait({ ms: route.holdMs });
            return required.handle(request);
        }
        return { status: 503, body: localFailure({ code: required.faults!.get(route.name)!, message: 'Fault injected by OM_FAULT' }) };
    };
}
