import { isLoopbackPeerAddress } from '@jini-ai/core/net';
import { oauthCallbackPath } from '../integration-oauth-contracts.js';
import type { HttpRequest, HttpResponse } from '../ports.js';

/** Decline the cross-site write and let the owner repeat the exact OAuth callback URL from a local document. */
export function oauthNavigationRefusal({ request, origin }: { request: HttpRequest; origin: string }): HttpResponse | undefined {
    if (request.method !== 'GET' || request.path !== oauthCallbackPath) return;
    const headers = request.headers ?? {};
    if (headers.host !== new URL(origin).host || headers.origin !== undefined || headers.upgrade !== undefined) return;
    if (!isLoopbackPeerAddress({ address: request.remoteAddress }) || headers['sec-fetch-site'] !== 'cross-site') return;
    if (headers['sec-fetch-mode'] !== 'navigate' || headers['sec-fetch-dest'] !== 'document') return;
    return { status: 403, contentType: 'text/html; charset=utf-8', headers: {
        'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
    }, body: '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Finish connecting</title><main><h1>Finish signing in</h1><p>The sign-in provider sent you back to this workspace. Select Finish connecting to confirm the return from this workspace.</p><p><a href="">Finish connecting</a></p></main>' };
}
