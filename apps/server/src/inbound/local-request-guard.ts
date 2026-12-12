import { isTrustedOrigin } from '@jini-ai/http-kit';
import type { HttpRequest, LocalRequestGuard } from '../ports.js';
import { isSandboxProxyRequest } from './sandbox-proxy.js';

export function createLocalRequestGuard({ publicOrigin }: { publicOrigin?: string }): LocalRequestGuard {
    return { allows: input => checkLocalOrigin({ ...input, publicOrigin }) };
}

/** Exact Host/Origin checks keep owner/static routes local; the public exception is route-bound.
 * Public POSTs require an exact Origin. No proxy header supplies authority. @complexity O(1).
 */
function checkLocalOrigin(required: { request: HttpRequest; origin: string; publicOrigin?: string }): boolean {
    const { request, origin, publicOrigin } = required;
    const inbound = { host: request.headers?.host, origin: request.headers?.origin, method: request.method, path: request.path };
    const ownHost = inbound.host?.toLowerCase() === new URL(origin).host;
    if (isSandboxProxyRequest({ request, origin })) return true;
    return isTrustedOrigin(inbound, { listenerOrigin: origin, publicOrigin: ownHost ? undefined : publicOrigin,
        publicRoute: () => publicRoute({ request }) && (inbound.origin !== undefined || request.method === 'GET') });
}

/** The public host grants no owner/static access; forwarded headers never influence admission. */
function publicRoute(required: { request: HttpRequest }): boolean {
    const { method, path } = required.request;
    if (path === '/web-events.js') return method === 'GET';
    if (path === '/c') return method === 'POST' || method === 'DELETE';
    if (path === '/consent') return method === 'POST';
    if (path === '/consent/client.min.js') return method === 'GET';
    return /^\/f\/[A-Za-z0-9_-]{1,100}$/.test(path);
}
