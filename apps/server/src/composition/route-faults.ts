import type { AppError } from '@open-marketing/contracts';
import type { HttpRequest, HttpResponse } from '../ports.js';
import { localFailure } from './local-auth.js';

/** Screens whose error state comes from an HTTP route rather than a tool, by their OM_FAULT name. */
const faultRoutes = [
    { name: 'http.approval', method: 'POST', path: /^\/api\/safety\/approvals\/[^/]+\/answer$/ },
    { name: 'http.modelCatalog', method: 'GET', path: /^\/api\/assistant\/settings$/ },
    { name: 'http.packageFiles', method: 'GET', path: /^\/api\/addons\/v1\/package-files$/ },
] as const;

/** Answer a named route with its configured failure. OM_FAULT is read only in development and test,
 * so the map is absent otherwise and every request reaches the real handler.
 * @example withRouteFaults({ handle, faults: new Map([['http.approval', 'unavailable']]) }) */
export function withRouteFaults(required: {
    handle: (request: HttpRequest) => Promise<HttpResponse>;
    faults?: ReadonlyMap<string, AppError['code']>;
}): (request: HttpRequest) => Promise<HttpResponse> {
    return async request => {
        const route = faultRoutes.find(item => item.method === request.method && item.path.test(request.path));
        const code = route && required.faults?.get(route.name);
        return code ? { status: 503, body: localFailure({ code, message: 'Fault injected by OM_FAULT' }) } : required.handle(request);
    };
}
