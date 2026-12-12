import { matchesRoute } from './route-match.js';
/** Local chat cards use an opaque origin assigned by the document's CSP sandbox. */
import { buildIsolatedSandboxProxyHtml } from '@jini-ai/ui/mcp-ui/surfaces';
import type { HttpRequest, HttpResponse } from '../ports.js';

export const sandboxProxyPath = '/sandbox-proxy';

/** True only for GET on the exact card path after listener admission. */
export function isSandboxProxyRequest({ request }: { request: HttpRequest }): boolean {
    return matchesRoute({ request, route: 'GET ' + sandboxProxyPath });
}

/** Card page that only the Studio origin may embed; it has no network access of its own.
 * @returns The proxy document, with the parent origin taken from the server and never from the URL.
 * @complexity O(1). */
export function sandboxProxyResponse(required: { origin: string }): HttpResponse {
    const policy = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors " + required.origin;
    return { status: 200, contentType: 'text/html; charset=utf-8', headers: { 'content-security-policy': policy },
        body: buildIsolatedSandboxProxyHtml({ hostOrigin: required.origin }) };
}
