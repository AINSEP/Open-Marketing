/** Development-only Studio source: npm run desktop:dev serves Studio from a Vite dev server
 * through this server, so the origin, owner cookie, CSP and card sandbox stay exactly as in production.
 * Off unless OM_STUDIO_DEV_URL names a loopback Vite server and OM_MODE is local-sandbox.
 */
import { z } from 'zod';
import type { Outcome } from '@open-marketing/contracts';
import type { HttpRequest, HttpResponse } from '../ports.js';
import { localFailure } from './local-auth.js';

export type StudioAssetSource = (required: { request: HttpRequest }) => Promise<HttpResponse>;

const devUrlSchema = z.url().max(2048).refine(value => {
    const url = new URL(value);
    return url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port !== '' && url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password;
});
/** Vite chooses CSS-as-module versus raw CSS and its HTML fallback from these request headers. */
const forwardedHeaders = ['accept', 'sec-fetch-dest'] as const;
const maxAssetBytes = 33554432;

/** Parse the dev-mode environment at the executable boundary.
 * @returns The Vite origin, undefined when dev mode is off, or a typed failure for a non-loopback URL.
 */
export function studioDevUrl(required: { env: Readonly<Record<string, string | undefined>> }): Outcome<string | undefined> {
    const raw = required.env.OM_STUDIO_DEV_URL;
    if (raw === undefined || raw === '') return { ok: true, value: undefined };
    if (required.env.OM_MODE !== 'local-sandbox') return localFailure({ code: 'invalid_input', message: 'OM_STUDIO_DEV_URL is only for local-sandbox development' });
    const parsed = devUrlSchema.safeParse(raw);
    return parsed.success ? { ok: true, value: parsed.data } : localFailure({ code: 'invalid_input', message: 'OM_STUDIO_DEV_URL must be http://127.0.0.1:<port>/' });
}

/** Forward authenticated GET asset requests to Vite; same path and query, no redirects followed.
 * @complexity One bounded loopback request per asset, buffered (dev modules and prebundled deps).
 */
export function createStudioDevProxy(required: { devUrl: string; fetch: typeof fetch }): StudioAssetSource {
    const origin = new URL(required.devUrl).origin;
    return async ({ request }) => {
        if (request.method !== 'GET') return { status: 405, body: localFailure({ code: 'invalid_input', message: 'Static assets require GET' }) };
        const url = new URL(request.path, origin);
        if (url.origin !== origin) return { status: 400, body: localFailure({ code: 'invalid_input', message: 'Invalid static path' }) };
        // Vite reads ?worker and ?worker_file as bare flags, so forward the original search string. A caller without one
        // gets the same flags rebuilt: URLSearchParams writes `?worker=`, which Vite serves as the plain module.
        url.search = request.rawQuery ?? new URLSearchParams(request.query).toString().replace(/=(?=&|$)/g, '');
        const headers = Object.fromEntries(forwardedHeaders.flatMap(name => request.headers?.[name] ? [[name, request.headers[name]]] : []));
        try {
            const response = await required.fetch(url, { headers, redirect: 'manual', signal: request.signal });
            const body = Buffer.from(await response.arrayBuffer());
            if (body.byteLength > maxAssetBytes) return { status: 502, body: localFailure({ code: 'unavailable', message: 'Studio dev asset too large' }) };
            return { status: response.status, contentType: response.headers.get('content-type') ?? 'application/octet-stream', body };
        } catch { return { status: 502, body: localFailure({ code: 'unavailable', message: 'Studio dev server is not reachable; is Vite running?' }) }; }
    };
}
