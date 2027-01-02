/** Declaration-driven native model broker. Run tokens enter; only the server-held provider key leaves. */
// JINI gap: createModelBroker has no upstream credential-rejection hook to mark the selected integration for reconnection.
import { observeFailureCause } from '../failure-detail.js';
import { z } from 'zod';
import { parseBoundary } from '@open-marketing/contracts';
import type { AppError, ClockPort, ObserverPort, Outcome, ReportedUsage, RunGrantMetadata } from '@open-marketing/contracts';
import type { HttpRequest, HttpResponse } from '../ports.js';
import type { RunGrantVerifierPort } from './om.js';

import { decodeSseFrames } from '@jini-ai/core/primitives';
import type { AssistantSettings, ModelProtocol, ModelProvider, IdPort } from '@open-marketing/contracts';
import type { CampaignSqlPort } from '@open-marketing/campaigns';
import { modelProtocols, modelRoute, providerRequest, captureUsage, emptyUsage, type RequestUsage } from '../model-protocols.js';
import { selectedModel } from '../model-providers.js';
import { appendUsage } from '../model-usage.js';
import { transportFailure, vendorFailure, vendorFrameFailure, type ModelFailure } from './model-failure.js';

/** Addons/composition owns sealed storage and the selected model. Keys never enter OM DTOs. */
export interface ModelCredentials {
    resolveProviderKey(required: { grant: RunGrantMetadata; signal: AbortSignal }): Promise<Outcome<{
        apiKey: string; settings: AssistantSettings; declaration: ModelProvider;
        requireReconnect?: (required: Record<string, never>) => Promise<Outcome<unknown>>;
    }>>;
}
type ResolvedModel = Extract<Awaited<ReturnType<ModelCredentials['resolveProviderKey']>>, { ok: true }>['value'];
type ModelSelection = ResolvedModel & { wire: Extract<ReturnType<typeof providerRequest>, { ok: true }>['value'] };

/** Composition supplies transport and a cancellable deadline. No retries or caller-selected URL.
 * A fixture implements the same contract without vendor access.
 */
export interface ModelUpstream {
    send(required: { url: string; headers: Readonly<Record<string, string>>; body: string; signal: AbortSignal; redirect: 'error' }): Promise<Response>;
    deadline(required: { timeoutMs: number }): { signal: AbortSignal; dispose(): void };
}

/** Local trace callbacks receive only the admitted selection, usage and the actual broker failure. */
export interface ModelTrace {
    requesting(required: { model: string; provider: string; apiKey: string }): void;
    usage(required: { usage: ReportedUsage }): void;
    failed(required: { error: ModelFailure }): void;
}

interface BrokerInput {
    request: HttpRequest; grants: RunGrantVerifierPort; credentials: ModelCredentials;
    upstream: ModelUpstream; clock: ClockPort; observer: ObserverPort; exactSecrets?: readonly string[]; usage?: { db: CampaignSqlPort; ids: IdPort };
    /** `title` marks a request without tools: the agent naming a new chat, which is no step of the turn. */
    trace?(required: { runId: string; title: boolean }): ModelTrace | undefined;
}

function traceIdentifiers(required: { input: BrokerInput; grant: Pick<RunGrantMetadata, 'grantId'> }) {
    const identifier = z.string().min(1).max(256).regex(/^[A-Za-z0-9._:-]+$/);
    const correlation = identifier.safeParse(required.input.request.headers?.['x-correlation-id']);
    const trace = identifier.safeParse(required.input.request.headers?.['x-trace-id']);
    return { correlationId: correlation.success ? correlation.data : required.grant.grantId,
        traceId: trace.success ? trace.data : required.grant.grantId };
}

/** The caller dropped the request, so nothing failed here: a 5xx would be recorded as a server failure. */
const calledOffStatus = 499;

function rejected(required: { status: number; failure?: ModelFailure; code: 'invalid_input' | 'forbidden' | 'unavailable' | 'limit_exceeded' | 'unauthenticated' }): HttpResponse {
    const message = required.code === 'unauthenticated' ? 'Reconnect the selected model provider in Integrations.' : 'Model broker request unavailable';
    return { status: required.status, body: { ok: false, error: { code: required.code, message, retryable: false, ...required.failure } } };
}

/** Authenticate native protocol headers as an OM bearer. Service/owner tokens must fail
 * the injected run verifier. A current model capability is required before reading the body.
 * @complexity O(1) plus the verifier's scoped lookup.
 */
async function verifyModelGrant(required: { input: BrokerInput; authorization: string | undefined }): Promise<Outcome<RunGrantMetadata>> {
    const result = await required.input.grants.verify({ authorization: required.authorization });
    if (!result.ok) return result;
    const grant = result.value;
    if (grant.revoked || grant.expiresAt <= required.input.clock.now({}) || !grant.capabilities.includes('model')) {
        return { ok: false, error: { code: 'forbidden', message: 'Model run authority unavailable', retryable: false } };
    }
    return result;
}

/** Parse the provider wire envelope, with a second byte bound for in-memory callers.
 * Tool-result messages may extend the 40-message initial context across Jini's default 100 tool turns.
 * @complexity O(b) time/space, b <=8 MiB; malformed/cyclic inputs return typed failures.
 */
async function modelBody(required: { request: HttpRequest; protocol: keyof typeof modelProtocols }): Promise<Outcome<Record<string, unknown>>> {
    const body = required.request.readBody ? await required.request.readBody({}) : { ok: true as const, value: required.request.body };
    if (!body.ok) return body;
    try {
        if (Buffer.byteLength(JSON.stringify(body.value), 'utf8') > 8388608) {
            return { ok: false, error: { code: 'limit_exceeded', message: 'Model request exceeds 8 MiB', retryable: false } };
        }
        const schema: z.ZodType<Record<string, unknown>> = modelProtocols[required.protocol].requestSchema;
        return parseBoundary({ schema, input: body.value });
    } catch { return { ok: false, error: { code: 'invalid_input', message: 'Invalid model request', retryable: false } }; }
}

/** Observers receive the same redacted diagnostic as the run. */
function observe(required: { input: BrokerInput; grant: RunGrantMetadata; outcome: string; failure?: ModelFailure }): void {
    try {
        required.input.observer.observe({ operation: 'server.model.request', outcome: required.outcome, runId: required.grant.runId,
            ...traceIdentifiers(required), ...required.failure });
    } catch { /* Telemetry cannot authorize or repeat a billed request. */ }
}

function reportFailure({ modelTrace, failure, ...evidence }: { input: BrokerInput; grant: RunGrantMetadata; modelTrace?: ModelTrace;
    outcome: string; failure: ModelFailure }): void {
    modelTrace?.failed({ error: failure });
    observe({ ...evidence, failure });
}

/** Translate native authentication headers to the same run token; never accept a vendor key. */
function brokerToken(required: { request: HttpRequest; protocol: keyof typeof modelProtocols }): string | undefined {
    const header = modelProtocols[required.protocol].tokenHeader;
    const token = required.request.headers?.[header];
    return header === 'authorization' ? token?.replace(/^Bearer /, '') : token;
}
function selectionFailure(required: { error: AppError }): HttpResponse {
    if (required.error.code === 'unauthenticated') return rejected({ status: 401, code: 'unauthenticated' });
    return { status: required.error.code === 'invalid_input' ? 400 : 503, body: { ok: false, error: required.error } };
}

/** Single authenticated model request, without automatic retry. Exact route and grant precede
 * body/key access; authority is rechecked after key resolution and intent persistence,
 * immediately before egress.
 * @example await handleModelRequest({ request, grants, credentials, upstream, clock, observer });
 * @returns Bounded SSE bytes or a redacted typed error; composition must mount this route explicitly.
 * @complexity O(b) request parsing and O(s) streaming, <=256 KiB request and <=2 MiB response.
 */
export async function handleModelRequest(required: BrokerInput): Promise<HttpResponse> {
    const route = modelRoute({ path: required.request.path });
    if (!route || required.request.method !== 'POST') return rejected({ status: 403, code: 'forbidden' });
    const token = brokerToken({ request: required.request, protocol: route.protocol });
    if (!token || !/^[^\s]{32,8192}$/.test(token)) return rejected({ status: 401, code: 'forbidden' });
    const authorization = 'Bearer ' + token;
    try {
        const grant = await verifyModelGrant({ input: required, authorization });
        if (!grant.ok) return { status: 403, body: grant };
        const body = await modelBody({ request: required.request, protocol: route.protocol });
        if (!body.ok) return { status: body.error.code === 'limit_exceeded' ? 413 : 400, body };
        return await openModelStream({ input: required, grant: grant.value, authorization, token, route, body: body.value });
    } catch (error) {
        observeFailureCause({ observer: required.observer, operation: 'server.model.request', error,
            context: traceIdentifiers({ input: required, grant: { grantId: 'unadmitted' } }) }, { classOnly: true });
        return rejected({ status: 503, code: 'unavailable' });
    }
}

/** Resolve only the accepted provider/model; all authentication stays inside the broker. */
async function modelSelection(required: { input: BrokerInput; grant: RunGrantMetadata; signal: AbortSignal; route: NonNullable<ReturnType<typeof modelRoute>>; body: Record<string, unknown> }): Promise<Outcome<ModelSelection>> {
    const credentials = await required.input.credentials.resolveProviderKey(required);
    if (!credentials.ok) return credentials;
    const { apiKey, settings, declaration } = credentials.value;
    const wireModel = required.route.wireModel ?? required.body.model;
    if (!/^[^\s]{1,8192}$/.test(apiKey) || settings.provider !== required.route.providerId || declaration.protocol !== required.route.protocol || settings.model !== wireModel) {
        return { ok: false, error: { code: 'invalid_input', message: 'Model selection differs from accepted run', retryable: false } };
    }
    const selection = selectedModel({ settings, providers: [{ id: required.route.providerId, declaration }] });
    if (!selection.ok) return selection;
    const wire = providerRequest({ settings, declaration, body: required.body, apiKey });
    return wire.ok ? { ok: true, value: { ...credentials.value, wire: wire.value } } : wire;
}

/** Every step of a run that may use tools offers them. A request without any is the agent naming a new chat. */
function isTitle({ grant, body }: { grant: RunGrantMetadata; body: Record<string, unknown> }): boolean {
    return grant.capabilities.includes('tools') && !(Array.isArray(body.tools) && body.tools.length);
}

/** Own the upstream reader/deadline until the listener cancels or finishes. All caller auth,
 * cookies, routing and beta headers are discarded; only fixed provider headers are constructed.
 * @complexity O(b) serialization, one upstream request and one active reader.
 */
async function openModelStream(required: { input: BrokerInput; grant: RunGrantMetadata; authorization: string; token: string; route: NonNullable<ReturnType<typeof modelRoute>>; body: Record<string, unknown> }): Promise<HttpResponse> {
    const { input, grant } = required;
    const title = isTitle({ grant, body: required.body });
    const modelTrace = input.trace?.({ runId: grant.runId, title });
    const admitted = await verifyModelGrant({ input, authorization: required.authorization });
    if (!admitted.ok) return { status: 403, body: admitted };
    const deadline = input.upstream.deadline({ timeoutMs: Math.min(300000, grant.expiresAt - input.clock.now({})) });
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, deadline.signal, ...(input.request.signal ? [input.request.signal] : [])]);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let cancelled = false;
    async function cancel() {
        if (cancelled) return;
        cancelled = true;
        signal.removeEventListener('abort', interrupted);
        controller.abort();
        deadline.dispose();
        try { await reader?.cancel(); } catch { /* An interrupted upstream is already closed. */ }
    }
    function interrupted() { void cancel(); }
    signal.addEventListener('abort', interrupted, { once: true });
    const lifetime = { signal, deadline: deadline.signal, cancel, attach: ({ response }: { response: Response }) => reader = response.body?.getReader() };
    try {
        const selection = await modelSelection({ ...required, signal });
        if (!selection.ok) { await cancel(); return selectionFailure(selection); }
        // A rejected key is reported by the turn's own step. Marked by the title beside it, the step would not reach the service at all.
        const { requireReconnect, ...chosen } = selection.value;
        return await dispatchModel({ ...required, selection: title ? chosen : { ...chosen, requireReconnect }, modelTrace, lifetime });
    } catch (error) {
        const diagnostic = reportStreamInterruption({ input, grant, modelTrace, deadline: deadline.signal, signal, error, secrets: [required.token, ...(input.exactSecrets ?? [])] });
        await cancel();
        return rejected({ status: diagnostic ? 503 : calledOffStatus, code: 'unavailable' });
    }
}

type StreamLifetime = { signal: AbortSignal; deadline: AbortSignal; cancel(): Promise<void>;
    attach(required: { response: Response }): ReadableStreamDefaultReader<Uint8Array> | undefined };

async function dispatchModel({ input, grant, modelTrace, lifetime, selection, route, authorization, token }: { input: BrokerInput; grant: RunGrantMetadata; authorization: string; token: string;
    route: NonNullable<ReturnType<typeof modelRoute>>; selection: ModelSelection; modelTrace?: ModelTrace; lifetime: StreamLifetime }): Promise<HttpResponse> {
    const { signal, cancel } = lifetime;
    const { settings, apiKey, declaration, wire } = selection;
    const provider = route.providerId;
    const trace = traceIdentifiers({ input, grant });
    const requestId = input.usage?.ids.next({});
    if (input.usage) await appendUsage({ db: input.usage.db, grant, requestId: requestId!, kind: 'intent', provider, model: settings.model, now: input.clock.now({}) });
    const current = await verifyModelGrant({ input, authorization });
    if (!current.ok || current.value.grantId !== grant.grantId || signal.aborted) {
        await cancel(); return rejected({ status: 403, code: 'forbidden' });
    }
    const secrets = [apiKey, token, ...(input.exactSecrets ?? [])];
    modelTrace?.requesting({ model: settings.model, provider, apiKey });
    try {
        const response = await input.upstream.send({ ...wire,
            headers: { 'content-type': 'application/json', ...wire.headers, 'x-correlation-id': trace.correlationId, 'x-trace-id': trace.traceId, 'x-om-run-id': grant.runId },
            signal, redirect: 'error' });
        const reader = lifetime.attach({ response });
        if (signal.aborted) { await reader?.cancel(); signal.throwIfAborted(); }
        if (!response.ok || !reader || response.headers.get('content-type')?.split(';')[0].trim() !== 'text/event-stream') {
            return await rejectedUpstream({ input, grant, modelTrace, selection, lifetime, response, reader, secrets });
        }
        observe({ input, grant, outcome: 'streaming' });
        return { status: 200, body: null, contentType: 'text/event-stream; charset=utf-8',
            stream: { chunks: cleanStream({ reader, signal, deadline: lifetime.deadline, status: response.status, input, grant, authorization, provider,
                protocol: declaration.protocol, model: settings.model, requestId, secrets, modelTrace }), cancel } };
    } catch (error) {
        const diagnostic = reportStreamInterruption({ input, grant, modelTrace, deadline: lifetime.deadline, signal, error, secrets });
        await cancel();
        return rejected({ status: diagnostic ? 502 : calledOffStatus, code: 'unavailable', failure: diagnostic });
    }
}

async function rejectedUpstream({ response, reader, secrets, lifetime, selection, ...evidence }: Pick<Parameters<typeof dispatchModel>[0], 'input' | 'grant' | 'modelTrace' | 'selection' | 'lifetime'> & {
    response: Response; reader?: ReadableStreamDefaultReader<Uint8Array>; secrets: readonly string[];
}): Promise<HttpResponse> {
    const { status } = response;
    const failure = await vendorFailure({ status, reader, exactSecrets: secrets });
    lifetime.signal.throwIfAborted();
    const unauthorized = status === 401;
    reportFailure({ ...evidence, failure, outcome: unauthorized ? 'credential_rejected' : 'upstream_rejected' });
    await lifetime.cancel();
    if (!unauthorized) return rejected({ status: 502, code: 'unavailable', failure });
    await selection.requireReconnect?.({});
    return rejected({ status: 401, code: 'unauthenticated' });
}

function reportStreamInterruption({ error, signal, deadline, secrets, ...evidence }: { input: BrokerInput; grant: RunGrantMetadata; modelTrace?: ModelTrace;
    error: unknown; signal: AbortSignal; deadline: AbortSignal; secrets: readonly string[] }): ModelFailure | undefined {
    if (signal.aborted && !deadline.aborted || evidence.input.request.signal?.aborted) {
        observe({ ...evidence, outcome: 'interrupted' });
        return;
    }
    const failure = transportFailure({ error, exactSecrets: secrets, timedOut: deadline.aborted });
    reportFailure({ ...evidence, failure, outcome: 'transport_failed' });
    return failure;
}

/** Redact complete SSE lines so secret fragments split across chunks cannot leak.
 * Invalid UTF-8, an oversized line/stream, interruption or revoked authority aborts the socket.
 * @complexity O(s) time, <=64 KiB pending line and <=2 MiB total incoming data. No replay.
 */
async function* cleanStream(required: { reader: ReadableStreamDefaultReader<Uint8Array>; signal: AbortSignal; deadline: AbortSignal; status: number; input: BrokerInput; grant: RunGrantMetadata; authorization: string; provider: string; protocol: ModelProtocol; model: string; requestId?: string; secrets: readonly string[]; modelTrace?: ModelTrace }): AsyncIterable<Uint8Array> {
    const usage = emptyUsage();
    const encoder = new TextEncoder();
    const pending: Uint8Array[] = [];
    try {
        for await (const frame of decodeSseFrames({ source: boundedSource(required) }, { maxBufferChars: 65536 })) {
            checkVendorFrame({ ...required, event: frame.event, data: frame.data });
            captureUsage({ protocol: required.protocol, data: frame.data, usage });
            const text = [...(frame.event === null ? [] : ['event: ' + frame.event]), ...frame.dataLines.map(line => 'data: ' + line)].join('\n') + '\n\n';
            const bytes = encoder.encode(redact({ text, secrets: required.secrets }));
            if (usage.stopped) pending.push(bytes);
            else yield bytes;
        }
        await completeStream({ ...required, usage });
        // Persist before releasing the final frame: native consumers can stop reading at the terminal marker.
        for (const bytes of pending) yield bytes;
        observe({ ...required, outcome: 'completed' });
    } catch (error) {
        if (!(error instanceof UpstreamStreamError)) reportStreamInterruption({ ...required, error });
        throw new Error('Model stream interrupted');
    }
}
class UpstreamStreamError extends Error {}

function checkVendorFrame({ event, data, status, secrets, ...evidence }: Pick<Parameters<typeof cleanStream>[0], 'input' | 'grant' | 'modelTrace' | 'secrets' | 'status'> & {
    event: string | null; data: string;
}): void {
    const failure = vendorFrameFailure({ event, data, status, exactSecrets: secrets });
    if (!failure) return;
    reportFailure({ ...evidence, outcome: 'upstream_rejected', failure });
    throw new UpstreamStreamError();
}

async function completeStream({ input, grant, requestId, provider, model, modelTrace, usage }: Pick<Parameters<typeof cleanStream>[0],
    'input' | 'grant' | 'requestId' | 'provider' | 'model' | 'modelTrace'> & { usage: RequestUsage }): Promise<void> {
    if (!usage.stopped) throw new Error('Model stream ended before completion');
    if (input.usage) await appendUsage({ db: input.usage.db, grant, requestId: requestId!, kind: 'completion', provider,
        model, usage, now: input.clock.now({}) });
    modelTrace?.usage({ usage: tokenCounts({ usage }) });
}

/** A count the service never reported stays undefined, so the trace leaves it out. */
function tokenCounts({ usage }: { usage: RequestUsage }): ReportedUsage {
    const { cacheWrite } = usage;
    return { inputTokens: usage.input, outputTokens: usage.output, cacheReadTokens: usage.cachedRead,
        cacheWriteTokens: cacheWrite && cacheWrite['5m'] + cacheWrite['1h'], reasoningTokens: usage.reasoning };
}

/** Validate UTF-8 and current authority before each bounded source chunk. O(s), <=2 MiB. */
async function* boundedSource(required: { reader: ReadableStreamDefaultReader<Uint8Array>; signal: AbortSignal; input: BrokerInput; grant: RunGrantMetadata; authorization: string }): AsyncIterable<string> {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let bytes = 0;
    while (true) {
        required.signal.throwIfAborted();
        const chunk = await required.reader.read();
        required.signal.throwIfAborted();
        const current = await verifyModelGrant({ input: required.input, authorization: required.authorization });
        if (!current.ok || current.value.grantId !== required.grant.grantId) throw new Error('Model stream authority lost');
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > 2097152) throw new Error('Model stream limit reached');
        const text = decoder.decode(chunk.value, { stream: true });
        for (let offset = 0; offset < text.length; offset += 8192) yield text.slice(offset, offset + 8192);
    }
    yield decoder.decode();
}

function redact(required: { text: string; secrets: readonly string[] }): string {
    let text = required.text;
    for (const secret of required.secrets) text = text.split(secret).join('[redacted]');
    return text;
}
