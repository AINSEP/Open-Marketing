import { isLoopbackPeerAddress } from '@jini-ai/core/net';
import { oauthCallbackPath } from '../integration-oauth-contracts.js';
import type { HttpRequest, HttpResponse } from '../ports.js';

/** Decline the cross-site write. The page says why and the link lets the owner repeat the exact URL
 * from a local document. The connector callback verifies browser-bound sealed state, which is not consumed. */
export function oauthNavigationRefusal({ request, origin }: { request: HttpRequest; origin: string }): HttpResponse | undefined {
    if (request.method !== 'GET' || !isOAuthCallback({ path: request.path })) return;
    const headers = request.headers ?? {};
    if (headers.host !== new URL(origin).host || headers.origin !== undefined || headers.upgrade !== undefined) return;
    if (!isLoopbackPeerAddress({ address: request.remoteAddress }) || headers['sec-fetch-site'] !== 'cross-site') return;
    if (headers['sec-fetch-mode'] !== 'navigate' || headers['sec-fetch-dest'] !== 'document') return;
    return { status: 403, contentType: 'text/html; charset=utf-8', headers: {
        'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
    }, body: '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Open Marketing</title><main><h1>Almost done</h1><p>For your safety, Open Marketing needs one more click to finish connecting this account.</p><p><a href="">Finish connecting</a></p></main>' };
}

function isOAuthCallback({ path }: { path: string }): boolean {
    return path === oauthCallbackPath || /^\/api\/connectors\/oauth\/callback\/[A-Za-z0-9_-]{1,100}$/.test(path);
}
