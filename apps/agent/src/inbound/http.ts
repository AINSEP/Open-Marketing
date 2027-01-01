/** Minimal loopback JSON control transport; no SSE or vendor routes in the local sandbox. */
import type { createServer, IncomingMessage, ServerResponse, Server } from 'node:http';
import { failureCause, type ObserverPort, type Outcome } from '@open-marketing/contracts';
import type { HttpListenerPort, HttpRequest, HttpResponse } from '../ports.js';

function failure(required: { message: string }): Outcome<never> {
    return { ok: false, error: { code: 'invalid_input', message: required.message, retryable: false } };
}

// JSON can use six bytes per UTF-16 code unit. Leave room for the grant, screen,
// credentials and plugin identifiers as well as the maximum-length run prompt.
const runBodyMaxBytes = 1024 * 1024;
const controlBodyMaxBytes = 128 * 1024;

/** Read only after credential/Host checks; JSON bytes are capped before accumulation. */
async function readBody(required: { incoming: IncomingMessage; maxBytes: number }): Promise<Outcome<unknown>> {
    if (required.incoming.headers['content-type']?.split(';')[0] !== 'application/json') return failure({ message: 'Expected JSON' });
    const chunks: Buffer[] = [];
    let bytes = 0;
    try {
        for await (const chunk of required.incoming.iterator({ destroyOnReturn: false })) {
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            bytes += buffer.byteLength;
            if (bytes > required.maxBytes) return failure({ message: 'Agent request is too large' });
            chunks.push(buffer);
        }
        return { ok: true, value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))) as unknown };
    } catch { return failure({ message: 'Malformed agent JSON' }); }
}

function send(required: { outgoing: ServerResponse; response: HttpResponse }): void {
    required.outgoing.writeHead(required.response.status, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' });
    required.outgoing.end(JSON.stringify(required.response.body));
}

/** Native Node callback wrapper. All authentication occurs before body iteration/JSON parsing. */
async function dispatch(required: { incoming: IncomingMessage; outgoing: ServerResponse; origin: string | null; observer?: ObserverPort; token: string; handle: (required: HttpRequest) => Promise<HttpResponse> }): Promise<void> {
    const { incoming } = required;
    if (incoming.headers.authorization !== 'Bearer ' + required.token) {
        send({ ...required, response: { status: 401, body: { ok: false, error: { code: 'unauthenticated', message: 'Agent control credential required', retryable: false } } } });
        return;
    }
    if (!required.origin || incoming.headers.host !== new URL(required.origin).host || incoming.headers.origin !== undefined) {
        send({ ...required, response: { status: 403, body: failure({ message: 'Agent control requires its loopback origin' }) } }); return;
    }
    try {
        const request = metadata({ incoming });
        if (!request.ok) { send({ ...required, response: { status: 400, body: request } }); return; }
        const body = incoming.method === 'POST' ? await readBody({ incoming, maxBytes: request.value.path === '/internal/v1/runs' ? runBodyMaxBytes : controlBodyMaxBytes }) : { ok: true as const, value: undefined };
        if (!body.ok) { send({ ...required, response: { status: 400, body } }); return; }
        send({ ...required, response: await required.handle({ ...request.value, body: body.value }) });
    } catch (error) {
        observeHandlerFailure({ observer: required.observer, error });
        send({ ...required, response: { status: 503, body: { ok: false, error: { code: 'unavailable', message: 'Agent control unavailable', retryable: false } } } });
    }
}

function observeHandlerFailure({ observer, error }: { observer?: ObserverPort; error: unknown }): void {
    try { observer?.observe({ operation: 'agent.http.request', outcome: 'unavailable',
            traceId: 'agent', correlationId: 'agent', vendorMessage: failureCause({ error }) }); }
    catch { /* Preserve the control response. */ }
}

function metadata(required: { incoming: IncomingMessage }): Outcome<HttpRequest> {
    const { incoming } = required;
    if (incoming.method !== 'GET' && incoming.method !== 'POST') return failure({ message: 'Unsupported method' });
    if (!incoming.url?.startsWith('/') || incoming.url.startsWith('//') || incoming.url.length > 4096) return failure({ message: 'Invalid control target' });
    const url = new URL(incoming.url, 'http://127.0.0.1');
    const query = Object.fromEntries(url.searchParams);
    if (Object.keys(query).length !== [...url.searchParams].length) return failure({ message: 'Duplicate query fields' });
    return { ok: true, value: { method: incoming.method, path: url.pathname, authorization: incoming.headers.authorization, query } };
}

/** Inert listener; start binds an ephemeral loopback port, stop closes all owned connections.
 * @example const listener = createAgentHttpListener({ createServer, token });
 */
export function createAgentHttpListener(required: { createServer: typeof createServer; observer?: ObserverPort; token: string }): HttpListenerPort & { origin(required: Record<string, never>): string | null } {
    let server: Server | undefined;
    let starting: Promise<Outcome<void>> | undefined;
    let origin: string | null = null;
    return {
        origin: () => origin,
        async start({ handle }) {
            if (server) return failure({ message: 'Agent listener already started' });
            server = required.createServer({ maxHeaderSize: 8192, requestTimeout: 5000, headersTimeout: 5000 },
                (incoming, outgoing) => { void dispatch({ incoming, outgoing, origin, token: required.token, observer: required.observer, handle }); });
            server.maxConnections = 16;
            server.maxHeadersCount = 32;
            const owned = server;
            starting = new Promise<Outcome<void>>(resolve => {
                function failed() { owned.off('listening', ready); owned.close(); server = undefined; resolve(failure({ message: 'Agent listener bind failed' })); }
                function ready() {
                    owned.off('error', failed);
                    const address = owned.address();
                    if (!address || typeof address === 'string') { failed(); return; }
                    origin = 'http://127.0.0.1:' + address.port;
                    resolve({ ok: true, value: undefined });
                }
                owned.once('error', failed); owned.once('listening', ready); owned.listen(0, '127.0.0.1');
            });
            try { return await starting; }
            finally { starting = undefined; }
        },
        async stop() {
            if (starting) await starting;
            const owned = server;
            server = undefined; origin = null;
            if (!owned) return { ok: true, value: undefined };
            return new Promise<Outcome<void>>(resolve => { owned.close(error => resolve(error ? failure({ message: 'Agent listener cleanup failed' }) : { ok: true, value: undefined })); owned.closeAllConnections(); });
        },
    };
}
