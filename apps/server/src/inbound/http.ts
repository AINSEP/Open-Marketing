import { failureCauseClass, observeFailureCause } from '../failure-detail.js';
/** Node transport only: bounded metadata/body reads, static studio assets, explicit lifecycle. */
import { apiFailureOutcome, browserSpanBatchMaxBytes, observabilityBrowserSpansPath } from '@open-marketing/contracts';
import { createHash } from 'node:crypto';
import { addAbortListener } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readBoundedBody } from '@jini-ai/http-kit/node-bridge';
import type { createNodeListener, NodeListener } from '@jini-ai/http-kit/node-listener';
import { REQUEST_ID_HEADER, resolveTraceIds, type ResolvedTraceIds } from '@jini-ai/http-kit/request-id';
import { z } from 'zod';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import { appErrorSchema, addonFolderJsonMaxBytes, uploadRequestMaxMs, addonPackageMaxBytes, chatDocumentMaxBytes, chatImageMaxBytes, chatUploadKind, fileToolOutputMaxBytes, modelBrokerMaxBytes } from '@open-marketing/contracts';
import type { AppError, IdPort, ObserverEvent, ObserverPort, Outcome } from '@open-marketing/contracts';
import type { HttpListenerPort, HttpRequest, HttpResponse, LocalRequestGuard } from '../ports.js';
import { localFailure, readLocalFile, type LocalFilesystem } from '../composition/local-auth.js';
import { libraryUploadBodyLimit } from './media.js';
import { oauthNavigationRefusal } from './oauth-navigation-refusal.js';
import { createLocalRequestGuard, isPublicForm, mediaType } from './local-request-guard.js';
import { sendResponse } from './http-response.js';
import { parseTraceparent } from '../observability/timing.js';
import { routeLabel } from '../observability/route-label.js';

/** Node effects are created only at composition; schedule is a cancellable shutdown deadline. */
export interface HttpEffects {
    createNodeListener: typeof createNodeListener;
    schedule(required: { callback: () => void; delayMs: number }): () => void;
}
/** Explicit listener port adds its actual address for ephemeral-port boot/readiness. */
export interface NodeHttpListener extends HttpListenerPort { origin(required: Record<string, never>): string | null }

/** Parse method/path/unique query/headers without consuming the body. Native callbacks implement
 * Node's positional ABI; tests exercise them through loopback HTTP. @complexity O(h+u), <=16 KiB headers/4096 URL chars.
 */
function requestMetadata(required: { incoming: IncomingMessage; signal: AbortSignal }): Outcome<HttpRequest> {
    const incoming = required.incoming;
    if (hasDuplicateAdmissionHeaders({ incoming })) return localFailure({ code: 'invalid_input', message: 'Duplicate request headers are not supported' });
    if (!allowedMethod({ method: incoming.method, url: incoming.url })) return localFailure({ code: 'invalid_input', message: 'Only GET, POST and DELETE on supported resources are allowed' });
    if (!incoming.url || incoming.url.length > 4096 || !incoming.url.startsWith('/') || incoming.url.startsWith('//')) {
        return localFailure({ code: 'invalid_input', message: 'Invalid request target' });
    }
    try {
        const url = new URL(incoming.url, 'http://127.0.0.1');
        const query = Object.fromEntries(url.searchParams);
        if (Object.keys(query).length !== [...url.searchParams].length) return localFailure({ code: 'invalid_input', message: 'Duplicate query parameters are not supported' });
        const headers: Record<string, string | undefined> = {};
        for (const [name, value] of Object.entries(incoming.headers)) {
            if (Array.isArray(value)) return localFailure({ code: 'invalid_input', message: 'Duplicate request headers are not supported' });
            headers[name] = value;
        }
        let body: Promise<Outcome<unknown>> | undefined;
        let bytes: Promise<Outcome<Uint8Array>> | undefined;
        const readBytes = () => bytes ??= readRawBody({ incoming, maxBytes: bodyLimit({ path: url.pathname, query }) });
        return { ok: true, value: { method: incoming.method as HttpRequest['method'], path: url.pathname, query, rawQuery: url.search, headers,
            authorization: headers.authorization, signal: required.signal, remoteAddress: incoming.socket?.remoteAddress,
            readRawBody: readBytes,
            readBody: () => body ??= readJsonBody({ headers, path: url.pathname, readBytes }) } };
    } catch { return localFailure({ code: 'invalid_input', message: 'Invalid request URL' }); }
}

function hasDuplicateAdmissionHeaders({ incoming }: { incoming: IncomingMessage }): boolean {
    const headers = incoming.headersDistinct;
    return ['host', 'origin', 'sec-fetch-site', 'content-type', 'authorization', 'upgrade'].some(name => (headers[name]?.length ?? 0) > 1);
}

/** GET/POST everywhere; DELETE for withdrawal, attachment rollback, and owner conversations. */
function allowedMethod(required: { method: string | undefined; url: string | undefined }): boolean {
    if (required.method === 'GET' || required.method === 'POST') return true;
    return required.method === 'DELETE' && (required.url === '/c' || required.url === '/api/attachments' || /^\/api\/conversations\/[^/?#\\]+$/.test(required.url ?? ''));
}

const ordinaryJsonMaxBytes = 128 * 1024;

/** Agent events can carry a full tool output in addition to the ordinary JSON envelope. */
function bodyLimit(required: { path: string; query: Record<string, string> }): number {
    if (required.path === '/api/attachments' && required.query.name !== undefined) return attachmentLimit({ name: required.query.name, kind: required.query.kind });
    if (required.path === '/api/media/upload') return libraryUploadBodyLimit;
    if (required.path === '/api/dev/events') return 2048;
    if (required.path === observabilityBrowserSpansPath) return browserSpanBatchMaxBytes;
    if (required.path === '/api/addons/v1/install') return addonFolderJsonMaxBytes;
    if (/^\/api\/agent\/v1\/runs\/[^/]+\/events$/.test(required.path)) return fileToolOutputMaxBytes + ordinaryJsonMaxBytes;
    return required.path.startsWith('/api/agent/v1/model/') ? modelBrokerMaxBytes : ordinaryJsonMaxBytes;
}

function attachmentLimit(required: { name: string; kind?: string }): number {
    if (required.kind === 'files') return addonFolderJsonMaxBytes;
    const limits = { zip: addonPackageMaxBytes, document: chatDocumentMaxBytes, media: chatImageMaxBytes };
    return limits[chatUploadKind(required)];
}

/** Lazy JSON/form edge; handlers call only after authentication.
 * @returns Unknown JSON for the route schema, or an input/size failure; no automatic retries.
 * @complexity O(b) time/space, b <= the route's byte limit. Node requestTimeout bounds delivery.
 */
async function readJsonBody(required: Pick<HttpRequest, 'headers' | 'path'> & { readBytes(): Promise<Outcome<Uint8Array>> }): Promise<Outcome<unknown>> {
    const contentType = mediaType(required);
    const isForm = isPublicForm(required) && contentType === 'application/x-www-form-urlencoded';
    if (contentType !== 'application/json' && !isForm)
        return localFailure({ code: 'invalid_input', message: 'Unsupported request body content type' });
    const bytes = await required.readBytes();
    if (!bytes.ok) return bytes;
    try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.value);
        return isForm ? parseFormBody({ text }) : { ok: true, value: JSON.parse(text) as unknown };
    } catch { return localFailure({ code: 'invalid_input', message: 'Malformed or interrupted JSON body' }); }
}

/** Read original bytes once for JSON/form parsing and signature verification, independent of MIME.
 * @returns Bounded bytes or a fixed size/interruption failure. @complexity O(b), b<=route limit. */
async function readRawBody(required: { incoming: IncomingMessage; maxBytes: number }): Promise<Outcome<Uint8Array>> {
    const result = await readBoundedBody({ incoming: required.incoming }, { maxBytes: required.maxBytes });
    if (result.ok) return { ok: true, value: result.bytes };
    return result.reason === 'too-large' ? localFailure({ code: 'limit_exceeded', message: 'Request body exceeds route limit' })
        : localFailure({ code: 'invalid_input', message: 'Interrupted request body' });
}

/** URL-encoded form transport keeps scalar strings, groups a repeated name (choice groups) and
 * rejects oversized forms. Which fields may repeat, and all other descriptor-based interpretation belongs to public.ts, not this Node boundary. */
function parseFormBody(required: { text: string }): Outcome<unknown> {
    if (/%(?![a-fA-F0-9]{2})/.test(required.text)) return localFailure({ code: 'invalid_input', message: 'Malformed form encoding' });
    const entries = [...new URLSearchParams(required.text)];
    const fields = new Map<string, string[]>();
    for (const [key, value] of entries) fields.set(key, [...fields.get(key) ?? [], value]);
    if (fields.size > 25 || [...fields.values()].some(values => values.length > 100) || entries.some(([key, value]) => key.length > 256 || value.length > 4096 || /\uFFFD/.test(key + value))) return localFailure({ code: 'limit_exceeded', message: 'Form fields exceed bounds' });
    return { ok: true, value: Object.fromEntries([...fields].map(([key, values]) => [key, values.length === 1 ? values[0] : values])) };
}

type HttpDiagnostic = NonNullable<ObserverEvent['http']>;
type ActiveSlot = { traceId: string; phase: NonNullable<HttpDiagnostic['slots']>[number]['phase']; request?: Pick<HttpRequest, 'method' | 'path'> };

/** Best-effort telemetry uses checked tracing IDs and fixed route templates. */
function observeRequest({ observer, trace, outcome, cause, errorCode, slot, http }: { observer: ObserverPort; trace: ResolvedTraceIds; outcome: string;
    cause?: { error: unknown }; errorCode?: AppError['code']; slot?: ActiveSlot; http?: HttpDiagnostic }): void {
    const diagnostic = http ?? (slot && /^(?:unavailable\.|5)/.test(outcome) ? { route: slotRoute(slot) } : undefined);
    const why = cause ? failureCauseClass(cause) : errorCode;
    const classification = requestClassification({ outcome, errorCode });
    try { observer.observe({ operation: 'server.http.request', outcome, ...(classification && { classification }), correlationId: trace.correlationId, traceId: trace.traceId,
        ...(diagnostic ? { http: diagnostic } : {}),
        ...(why ? { vendorMessage: why } : {}) }); }
    catch { /* Diagnostics cannot turn a sent response into a failed operation. */ }
}

function requestClassification({ outcome, errorCode }: { outcome: string; errorCode?: string }) {
    if (outcome === 'unavailable.overloaded' || outcome === 'unavailable.listener-full') return 'limited';
    if (outcome.startsWith('unavailable.')) return 'error';
    const status = Number(outcome);
    return status >= 400 ? apiFailureOutcome({ status, code: errorCode }) : undefined;
}

const failureEnvelope = z.strictObject({ ok: z.literal(false), error: appErrorSchema });

/** The fixed error code of a reply that uses OM's envelope. Its message stays out of the log. */
function serverErrorCode({ response }: { response: HttpResponse }): AppError['code'] | undefined {
    if (response.status < 400) return undefined;
    try { return failureEnvelope.safeParse(response.body).data?.error.code; }
    catch { /* An unreadable diagnostic must not change the response. */ return undefined; }
}

/** All application 5xx replies carry a header, including routes with their own response format. */
function stampIncident({ response, traceId }: { response: HttpResponse; traceId: string }): HttpResponse {
    if (response.status < 500) return response;
    const failure = failureEnvelope.safeParse(response.body);
    return { ...response, headers: { ...response.headers, 'x-incident-id': traceId },
        body: failure.success ? { ok: false, error: { ...failure.data.error, incidentId: traceId } } : response.body };
}

async function replyUnavailable({ outgoing, traceId }: { outgoing: ServerResponse; traceId: string }): Promise<void> {
    if (outgoing.headersSent) { outgoing.destroy(); return; }
    const response = { status: 503, body: localFailure({ message: 'HTTP request unavailable' }) };
    await sendResponse({ outgoing, response: stampIncident({ response, traceId }) });
}

/** Dispatch through an authenticated app handler and map opaque transport faults to typed replies. */
async function dispatchRequest(required: {
    incoming: IncomingMessage; outgoing: ServerResponse; listener: NodeHttpListener;
    handle: (required: HttpRequest) => Promise<HttpResponse>; observer: ObserverPort; trace: ResolvedTraceIds; signal: AbortSignal;
    guard: LocalRequestGuard; slot: ActiveSlot;
}): Promise<void> {
    const { outgoing, trace, slot } = required;
    let outcome = 'unavailable.dispatch';
    let cause: { error: unknown } | undefined;
    let errorCode: AppError['code'] | undefined;
    try {
        const request = requestMetadata({ incoming: required.incoming, signal: required.signal });
        if (!request.ok) { outcome = '400'; await sendResponse({ outgoing, response: { status: 400, body: request } }); return; }
        slot.request = { method: request.value.method, path: request.value.path };
        const origin = required.listener.origin({});
        const rejection = origin ? required.guard.reject({ request: request.value, origin }) : 403;
        if (rejection !== null) {
            outcome = String(rejection);
            const continuation = rejection === 403 && origin ? oauthNavigationRefusal({ request: request.value, origin }) : undefined;
            await sendResponse({ outgoing, response: continuation ?? rejectedRequest({ status: rejection }) });
            return;
        }
        slot.phase = 'handler';
        const response = await required.handle({ ...request.value, onTrace: traceAdopter({ trace, incoming: required.incoming }) });
        slot.phase = 'response';
        outcome = response.unavailableReason === 'stopping' ? 'unavailable.stopping' : String(response.status);
        if (!response.unavailableReason) errorCode = serverErrorCode({ response });
        await sendResponse({ outgoing, response: stampIncident({ response, traceId: trace.traceId }) });
    } catch (error) {
        cause = { error };
        outcome = 'unavailable.dispatch';
        await replyUnavailable({ outgoing, traceId: trace.traceId });
    } finally {
        observeRequest({ ...required, outcome, cause, errorCode });
    }
}

/** A caller's own trace id stays the incident id. Otherwise use the active span's, so the incident leads to its trace. */
function traceAdopter({ trace, incoming }: { trace: ResolvedTraceIds; incoming: IncomingMessage }): NonNullable<HttpRequest['onTrace']> {
    const fromCaller = incoming.headers['x-trace-id'] === trace.traceId;
    return ({ traceId }) => {
        if (!fromCaller && /^[a-f0-9]{32}$/.test(traceId)) Object.assign(trace, { traceId });
    };
}

function rejectedRequest({ status }: { status: 403 | 415 }): HttpResponse {
    return status === 403 ? { status, body: localFailure({ code: 'forbidden', message: 'Request origin is not allowed' }) }
        : { status, body: localFailure({ code: 'invalid_input', message: 'Expected application/json' }) };
}

const maxActiveRequests = 64;
/** Jini's own gate. It counts a request until its handler settles and refuses the rest without calling OM. */
const listenerMaxInFlight = 128;
const overloadResponse: HttpResponse = {
    status: 503, headers: { 'retry-after': '1' },
    body: { ok: false, error: { code: 'limit_exceeded', message: 'Server busy. Retry shortly.', retryable: true } satisfies AppError },
};

type ListenerBinding = { ids: IdPort; observer: ObserverPort; guard: LocalRequestGuard; listener: NodeHttpListener;
    handle(required: HttpRequest): Promise<HttpResponse> };

function slotRoute({ request }: Pick<ActiveSlot, 'request'>): string {
    return request ? routeLabel(request) : 'unparsed';
}

function slotList({ slots }: { slots: ReadonlySet<ActiveSlot> }): NonNullable<HttpDiagnostic['slots']> {
    return [...slots].map(({ traceId, request, phase }) => ({ traceId, route: slotRoute({ request }), phase }));
}

function overloadDiagnostic({ incoming, signal, active }: { incoming: IncomingMessage; signal: AbortSignal; active: ReadonlySet<ActiveSlot> }): HttpDiagnostic {
    const request = requestMetadata({ incoming, signal });
    return { route: request.ok ? routeLabel(request.value) : 'unparsed', slots: slotList({ slots: active }) };
}

/** Run one admitted request and record who holds Jini's slots when this one takes the last of them: nothing
 * later reaches OM to say why. The newest holder's route labels the line. */
async function runSlot(required: Parameters<typeof dispatchRequest>[0] & { unsettled: Set<ActiveSlot>; ids: IdPort }): Promise<void> {
    const { unsettled, slot, trace } = required;
    unsettled.add(slot);
    try {
        const pending = dispatchRequest(required);
        // dispatchRequest has read this request's method and path by the time it first waits.
        if (unsettled.size === listenerMaxInFlight) observeRequest({ observer: required.observer, trace, outcome: 'unavailable.listener-full',
            http: { route: slotRoute(slot), slots: slotList({ slots: unsettled }) } });
        await pending;
    } finally { unsettled.delete(slot); }
}

/** Preserve OM's overload envelope within Jini's outer socket and request limits. */
function bindRequestHandler(required: ListenerBinding): Parameters<typeof createNodeListener>[0]['dispatcher'] {
    const active = new Set<ActiveSlot>();
    /** Also holds requests whose client left while the handler is still running. */
    const unsettled = new Set<ActiveSlot>();
    return { async handle({ incoming, out }, { signal }) {
        const resolved = resolveTraceIds(incoming.headers, { mint: () => required.ids.next({}) });
        const parent = parseTraceparent({ value: typeof incoming.headers.traceparent === 'string' ? incoming.headers.traceparent : undefined });
        const trace = parent ? { ...resolved, traceId: parent.traceId } : resolved;
        out.setHeader(REQUEST_ID_HEADER, trace.requestId);
        if (active.size >= maxActiveRequests) {
            const http = overloadDiagnostic({ incoming, signal, active });
            await sendResponse({ outgoing: out, response: stampIncident({ response: overloadResponse, traceId: trace.traceId }) });
            observeRequest({ ...required, trace, outcome: 'unavailable.overloaded', http });
            return;
        }
        const slot: ActiveSlot = { traceId: trace.traceId, phase: 'admission' };
        active.add(slot);
        const release = (): void => {
            active.delete(slot);
        };
        // Jini signals a disconnected response and keeps its own slot until dispatch settles.
        // Release OM's response slot even if the route is still unwinding or cancelling a stream.
        const disconnect = addAbortListener(signal, release);
        try { await runSlot({ ...required, incoming, outgoing: out, trace, signal, slot, unsettled }); }
        finally { disconnect[Symbol.dispose](); release(); }
    } };
}

/** An unavailable preferred port is the only reason to try one new ephemeral listener. */
async function startListener({ listener, observer }: { listener: NodeListener; observer: ObserverPort }): Promise<boolean> {
    try { await listener.start(); return listener.origin() !== null; }
    catch (error) {
        observeFailureCause({ observer, operation: 'server.http.bind', context: { traceId: 'boot', correlationId: 'boot' }, error }, { classOnly: true });
        return false;
    }
}

/** Inert factory. Jini owns the loopback listener, response lifetime and graceful drain. */
export function createNodeHttpListener(required: {
    host: '127.0.0.1'; port: number; preferredPort?: number; effects: HttpEffects; ids: IdPort; observer: ObserverPort; publicOrigin?: string;
}, optional: { guard?: LocalRequestGuard } = {}): NodeHttpListener {
    const guard = optional.guard ?? createLocalRequestGuard({ publicOrigin: required.publicOrigin });
    let owned: NodeListener | undefined;
    const listener: NodeHttpListener = {
        origin: () => owned?.origin() ?? null,
        async start({ handle }) {
            if (owned) return localFailure({ code: 'conflict', message: 'HTTP listener has already started' });
            const dispatcher = bindRequestHandler({ ...required, guard, listener, handle });
            const ports = required.port === 0 && required.preferredPort ? [required.preferredPort, 0] : [required.port];
            for (const port of ports) {
                owned = required.effects.createNodeListener({ host: required.host, port, dispatcher,
                    // Jini's 15 s default receive limit cuts off file uploads; headers keep their own short limit.
                    limits: { maxInFlight: listenerMaxInFlight, requestTimeout: uploadRequestMaxMs } });
                if (await startListener({ listener: owned, observer: required.observer })) return { ok: true, value: undefined };
            }
            owned = undefined;
            return localFailure({ message: 'Could not bind the local HTTP listener' });
        },
        async stop() {
            const current = owned;
            owned = undefined;
            try { await current?.stop(); return { ok: true, value: undefined }; }
            catch { return localFailure({ message: 'HTTP listener cleanup failed' }); }
        },
    };
    return listener;
}

const contentTypes: Readonly<Record<string, string>> = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
};

/** The build puts a content hash in these names, so a changed file always has a new address. */
const hashedAsset = /^\/assets\/.+-[\w-]{8}\.[a-z0-9]+$/;
/** Without this, the transport's no-store default makes every opening download the whole app again. */
const keepForever = { 'cache-control': 'private, max-age=31536000, immutable', vary: 'accept-encoding' };
const largestAssetBytes = 8388608;

function acceptsBrotli({ request }: { request: HttpRequest }): boolean {
    return (request.headers?.['accept-encoding'] ?? '').split(',').some(entry => /^\s*br\s*(?:;(?!\s*q=0(?:\.0*)?\s*$).*)?$/.test(entry));
}

/** A hashed file, as the copy the build compressed (development/scripts/compress-assets.mjs) when there is one and the browser takes it. */
async function hashedFile({ request, fs, file }: { request: HttpRequest; fs: LocalFilesystem; file: string }): Promise<Pick<HttpResponse, 'body' | 'headers'>> {
    const packed = acceptsBrotli({ request })
        ? await readLocalFile({ fs, path: file + '.br', maxBytes: largestAssetBytes }).catch(() => { /* The compressed sidecar is optional. The plain asset remains available. */ return undefined; }) : undefined;
    if (packed) return { body: packed, headers: { ...keepForever, 'content-encoding': 'br' } };
    return { body: await readLocalFile({ fs, path: file, maxBytes: largestAssetBytes }), headers: keepForever };
}

/** Validate built index before readiness; missing output fails boot with a build instruction. */
export async function prepareStudioAssets(required: { fs: LocalFilesystem; studioRoot: string }): Promise<Outcome<string>> {
    try {
        const root = await required.fs.realpath(required.studioRoot);
        await readLocalFile({ fs: required.fs, path: join(root, 'index.html'), maxBytes: 1048576 });
        return { ok: true, value: root };
    } catch { return localFailure({ message: 'Built studio assets are unavailable; build @open-marketing/studio first' }); }
}

/** Changes whenever Studio is rebuilt, because the built index names content-hashed files. Open tabs compare it. */
export async function serveBuildIdentity(required: { fs: LocalFilesystem; studioRoot: string }): Promise<HttpResponse> {
    try {
        const index = await readLocalFile({ fs: required.fs, path: join(required.studioRoot, 'index.html'), maxBytes: 1048576 });
        return { status: 200, body: { buildIdentity: createHash('sha256').update(index).digest('hex') } };
    } catch { return { status: 404, body: localFailure({ message: 'Built studio assets are unavailable' }) }; }
}

/** The file to serve: /assets paths name real built files. A page address is one with no extension, or a browser
 * navigation whose dot does not name a file type this server serves (a page address may contain a dot). */
function studioFile({ request, path }: { request: HttpRequest; path: string }): string {
    const extension = extname(path);
    if (path.startsWith('/assets/')) return path.slice(1);
    const page = !extension || (!contentTypes[extension] && request.headers?.accept?.includes('text/html'));
    return page ? 'index.html' : path.slice(1);
}

/** Reject encoded traversal and sensitive extensions; resolve symlinks before containment checks.
 * SPA routes serve index.html; the API namespace never does. No directory listing.
 * @returns HTML/bytes or a typed 404/400. @complexity O(b), b <=8 MiB per asset.
 */
export async function serveStudioAsset(required: { request: HttpRequest; fs: LocalFilesystem; studioRoot: string; observer?: ObserverPort; context?: Pick<ObserverEvent, 'correlationId' | 'traceId'> }): Promise<HttpResponse> {
    if (required.request.method !== 'GET') return { status: 405, body: localFailure({ code: 'invalid_input', message: 'Static assets require GET' }) };
    try {
        const path = decodeURIComponent(required.request.path);
        if (path.includes('\0') || path.includes('\\') || path.split('/').some(segment => segment === '..' || segment === '.')) {
            return { status: 400, body: localFailure({ code: 'invalid_input', message: 'Invalid static path' }) };
        }
        const relativePath = studioFile({ request: required.request, path });
        const type = path === '/api' || path.startsWith('/api/') ? undefined : contentTypes[extname(relativePath)];
        if (!type) return { status: 404, body: localFailure({ code: 'invalid_input', message: 'Asset not found' }) };
        const file = await required.fs.realpath(resolve(required.studioRoot, relativePath));
        const containment = relative(required.studioRoot, file);
        if (isAbsolute(containment) || containment.startsWith('..')) return { status: 404, body: localFailure({ code: 'forbidden', message: 'Asset is outside studio' }) };
        if (hashedAsset.test(path)) return { status: 200, contentType: type, ...await hashedFile({ request: required.request, fs: required.fs, file }) };
        return { status: 200, contentType: type, body: await readLocalFile({ fs: required.fs, path: file, maxBytes: largestAssetBytes }) };
    } catch (error) {
        if (required.observer && required.context) observeFailureCause({ observer: required.observer, context: required.context,
            operation: 'server.http.asset', error }, { classOnly: true });
        return { status: 404, body: localFailure({ code: 'invalid_input', message: 'Asset not found' }) };
    }
}
