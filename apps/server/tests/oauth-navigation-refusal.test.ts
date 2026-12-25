import { expect, it } from 'vitest';
import { oauthCallbackPath } from '../src/integration-oauth-contracts.js';
import { createLocalRequestGuard } from '../src/inbound/local-request-guard.js';
import { oauthNavigationRefusal } from '../src/inbound/oauth-navigation-refusal.js';
import type { HttpRequest } from '../src/ports.js';

const origin = 'http://127.0.0.1:4321';
const path = '/api/connectors/oauth/callback/fixture-id';
const headers = {
    host: new URL(origin).host, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document',
};
const request = { method: 'GET', path, remoteAddress: '127.0.0.1', headers } satisfies Pick<HttpRequest, 'method' | 'path' | 'remoteAddress' | 'headers'>;
const guard = createLocalRequestGuard({});

it('admits the connector callback navigation without a continuation page', () => {
    expect(guard.reject({ request, origin })).toBeNull();
    expect(oauthNavigationRefusal({ request, origin })).toBeUndefined();
});

it('admits the connector callback when the browser sends the local origin header', () => {
    const input = { request: { ...request, headers: { ...headers, origin } }, origin };
    expect(guard.reject(input)).toBeNull();
    expect(oauthNavigationRefusal(input)).toBeUndefined();
});

it('keeps the same-origin continuation page for oauthCallbackPath', () => {
    const input = { request: { ...request, path: oauthCallbackPath }, origin };
    expect(guard.reject(input)).toBe(403);
    const response = oauthNavigationRefusal(input);
    expect(response).toMatchObject({ status: 403, contentType: 'text/html; charset=utf-8', headers: { 'referrer-policy': 'no-referrer' } });
    expect(response?.body).toContain('The sign-in provider sent you back to this workspace.');
    expect(response?.body).toContain('Finish connecting to confirm the return from this workspace.');
    expect(response?.body).toContain('<a href="">Finish connecting</a>');
});

it.each<Partial<HttpRequest>>([
    { method: 'POST' }, { method: 'DELETE' },
    { headers: { 'sec-fetch-dest': 'iframe' } }, { headers: { 'sec-fetch-mode': 'cors' } },
    { headers: { origin: 'https://evil.example' } }, { headers: { upgrade: 'websocket' } }, { headers: { host: 'localhost:4321' } },
    { remoteAddress: '192.0.2.1' }, { path: '/api/connectors/oauth/start/fixture-id' },
    { path: path + '/extra' }, { path: path + '%2fextra' }, { path: path + '/' },
    { path: oauthCallbackPath, headers: { origin } },
])('keeps a near match refused without a continuation (%j)', (variant) => {
    const input = { request: { ...request, ...variant, headers: { ...headers, ...variant.headers } }, origin };
    expect(guard.reject(input)).toBe(403);
    expect(oauthNavigationRefusal(input)).toBeUndefined();
});
