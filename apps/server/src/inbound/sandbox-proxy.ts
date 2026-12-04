import { matchesRoute } from './route-match.js';
/** Local address for chat cards. A different hostname gives cards their own browser origin, so a
 * card cannot read the owner cookie, call owner routes or inherit the desktop window's strict policy. */
import { buildIsolatedSandboxProxyHtml } from '@jini-ai/ui/mcp-ui/surfaces';
import type { HttpRequest, HttpResponse } from '../ports.js';

export const sandboxProxyPath = '/sandbox-proxy';

/** True only for GET on the exact card path at localhost on this server's own port. @complexity O(1). */
export function isSandboxProxyRequest(required: { request: HttpRequest; origin: string }): boolean {
    const { request, origin } = required;
    return matchesRoute({ request, route: 'GET ' + sandboxProxyPath })
        && request.headers?.host === 'localhost:' + new URL(origin).port;
}

/** Card page that only the Studio origin may embed; it has no network access of its own.
 * @returns The proxy document, with the parent origin taken from the server and never from the URL.
 * @complexity O(1). */
export function sandboxProxyResponse(required: { origin: string }): HttpResponse {
    const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors " + required.origin;
    return { status: 200, contentType: 'text/html; charset=utf-8', headers: { 'content-security-policy': policy },
        body: buildIsolatedSandboxProxyHtml({ hostOrigin: required.origin }) };
}
