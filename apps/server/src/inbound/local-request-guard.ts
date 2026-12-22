import { isTrustedOrigin } from '@jini-ai/http-kit';
import { isLoopbackPeerAddress } from '@jini-ai/core/net';
import type { HttpRequest, LocalRequestGuard } from '../ports.js';

export function createLocalRequestGuard({ publicOrigin }: { publicOrigin?: string }): LocalRequestGuard {
    return { reject: input => rejectRequest({ ...input, publicOrigin }) };
}

function rejectRequest({ request, origin, publicOrigin }: { request: HttpRequest; origin: string; publicOrigin?: string }): 403 | 415 | null {
    if (!isLoopbackPeerAddress({ address: request.remoteAddress })) return 403;
    const bound = new URL(origin);
    const headers = request.headers ?? {};
    if (headers.host !== bound.host) {
        if (!publicOrigin || !admitsPublishedRequest({ request, origin, publicOrigin })) return 403;
    } else if (!sameLocalOrigin({ request, origin }) && !isBootstrapNavigation({ request })) return 403;
    return requiresJson({ request }) && mediaType(request) !== 'application/json' ? 415 : null;
}

function isBootstrapNavigation({ request }: { request: HttpRequest }): boolean {
    const headers = request.headers ?? {};
    return request.method === 'GET' && request.path === '/bootstrap' && headers.upgrade === undefined
        && headers['sec-fetch-mode'] === 'navigate' && headers['sec-fetch-dest'] === 'document';
}

function sameLocalOrigin({ request, origin }: { request: HttpRequest; origin: string }): boolean {
    const headers = request.headers ?? {};
    if (headers.origin !== undefined && headers.origin !== origin) return false;
    const site = headers['sec-fetch-site'];
    return site === undefined || site === 'same-origin' || site === 'none' || isPageNavigation({ request });
}

/** A browser opening a Studio page from a link or an extension. Framed loads and the API keep the site rule. */
function isPageNavigation({ request: { method, path, headers = {} } }: { request: HttpRequest }): boolean {
    return method === 'GET' && headers['sec-fetch-mode'] === 'navigate' && headers['sec-fetch-dest'] === 'document'
        && !path.startsWith('/api/');
}

/** A separately configured public authority can serve only public resources. */
function admitsPublishedRequest({ request, origin, publicOrigin }: { request: HttpRequest; origin: string; publicOrigin: string }): boolean {
    const published = new URL(publicOrigin);
    const headers = request.headers ?? {};
    if (headers.upgrade !== undefined || headers.host !== published.host || !isPublishedRoute({ request })) return false;
    return isTrustedOrigin({ host: headers.host, origin: headers.origin, method: request.method, path: request.path },
        { listenerOrigin: origin, publicOrigin, publicRoute: () => headers.origin === publicOrigin || request.method === 'GET' });
}

function isPublishedRoute({ request }: { request: HttpRequest }): boolean {
    const { method, path } = request;
    if (path === '/web-events.js' || path === '/consent/client.min.js') return method === 'GET';
    if (path === '/c') return method === 'POST' || method === 'DELETE';
    if (path === '/consent') return method === 'POST';
    return /^\/f\/[A-Za-z0-9_-]{1,100}$/.test(path);
}

export function mediaType({ headers }: Pick<HttpRequest, 'headers'>): string | undefined {
    return headers?.['content-type']?.split(';')[0].trim().toLowerCase();
}

export function isPublicForm({ path }: Pick<HttpRequest, 'path'>): boolean {
    return /^\/f\/[A-Za-z0-9_-]{1,100}$/.test(path);
}

/** Public ingress (forms, consent, /c beacons and body-less withdrawal) and endpoints that consume
 * original bytes own their content types. The JSON rule covers the owner API surface only. */
function requiresJson({ request }: { request: HttpRequest }): boolean {
    if (request.method === 'GET') return false;
    const { path } = request;
    return !isPublicForm(request) && path !== '/consent' && path !== '/c' && !path.startsWith('/hooks/agent-plugins/')
        && !(request.method === 'POST' && path === '/api/attachments')
        && !(request.method === 'DELETE' && /^\/api\/conversations\/[^/]+$/.test(path));
}
