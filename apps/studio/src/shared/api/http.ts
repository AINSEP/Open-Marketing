import { readOnlyTools } from './read-tools.js';
import { diagnosticExportCredentialPath, diagnosticExportCredentialReceiptSchema, diagnosticExportPath, diagnosticExportViewSchema } from '@open-marketing/contracts';
import { createObservabilityClient } from '@jini-ai/observability/client';
import { diagnosticRetentionPath, diagnosticRetentionViewSchema } from '@open-marketing/contracts';
import { databaseBackupPath, databaseBackupViewSchema } from '@open-marketing/contracts';
import { audienceEmailsSchema, connectorGrantListSchema, connectorGrantRevokedSchema, connectorGrantsPath, chatDocumentMaxBytes, conversationMoveSchema } from '@open-marketing/contracts';
import { observabilitySummaryPath, observabilitySummarySchema, observabilityTracesPath, observabilitySummaryQuerySchema, traceDetailSchema } from '@open-marketing/contracts';
import { campaignDetailSchema, campaignSummarySchema } from '@open-marketing/campaign-wire';
import { localAccessLockSchema, localAccessPath, localAccessSetTool, localAccessStatusSchema, memoryPath, memorySnapshotSchema, workspaceLanguagePath, workspaceLanguageSchema } from '@open-marketing/contracts';
import { productUsageSettingsSchema, usageSharingPath } from '@open-marketing/contracts';
import { voiceAvailabilityPath, voiceAvailabilitySchema, voiceTranscribePath, voiceTranscriptSchema } from '@open-marketing/contracts';
import { budgetAlertSettingsSchema, budgetAlertLinkSchema, tokenPasteSchema, conversionSettingsStatusSchema, setConversionSettingsSchema, mailProviderSettingsSchema, oauthClientStatusSchema, pluginSecretQuerySchema, pluginSecretSaveSchema, pluginSecretStatusSchema, captureEventSchema, recentEventsSchema, assistantUsageSchema, confirmationCardSchema, toolOperationSchema, surfaceAcknowledgementSchema, toolCallSchema, toolResultSchema, syncProblemListSchema } from '@open-marketing/contracts';
/** Cookie-authenticated owner transport. Server state is validated before reaching presentation. */
import { z } from 'zod';
import { readFetchResponseText, ResponseLimitExceededError } from '@jini-ai/platform/fetch-with-timeout';
import { addonPackageFilesSchema, addonPackageFilesQuerySchema, addonListRequestSchema, addonListSchema, integrationListSchema, integrationSummarySchema, connectIntegrationTokenSchema, pageQuerySchema } from '@open-marketing/contracts';
import { chatAttachmentSchema, assistantRunRequestSchema, assistantRunRequestError, assistantSettingsSchema, assistantSettingsStatusSchema, conversationListSchema, conversationSchema, appErrorSchema, approvalResponseSchema, epochSchema, idSchema, runEventSchema, parseBoundary , mediaItemSchema, mediaPageSchema } from '@open-marketing/contracts';
import { addonAttachmentRefSchema, addonFolderJsonMaxBytes, uploadRequestMaxMs, addonUploadSchema, chatUploadKind, browserBackendFormSchema, browserBackendListSchema, browserOwnerStateSchema, calendarPageSchema, officePageSchema, officePayloadMaxBytes, schedulerPageSchema, officeReplySchema } from '@open-marketing/contracts';
import type { AppError, ObserverPort, Outcome } from '@open-marketing/contracts';
import type { BrowserCommand, RunEventDelivery, StudioApiPort, StudioRuntime, StudioStartResult, StudioTrace } from './types.js';
import { withRefreshHint } from './write-error.js';
import { timeoutReason } from './timeout.js';
import { createSharedReads, type SharedReads } from './shared-reads.js';
import { createStudioToolOperations } from './tool-operation.js';
import { leadDisplaySchema, leadStageRequestSchema, oauthClientSetSchema, oauthStatusQuerySchema, pluginOAuthStatusSchema, isSafeUiValue, parseStudioSnapshot } from './validation.js';

interface Dependencies {
    readonly baseUrl: string;
    /** Native fetch ABI; composition/fixtures provide the implementation. */
    readonly fetch: typeof fetch;
    readonly runtime: StudioRuntime;
    readonly observer: ObserverPort;
    readonly toolOperations?: StudioApiPort['toolOperations'];
}
type Connected = Dependencies & { readonly sharedReads: SharedReads };
const envelope = z.discriminatedUnion('ok', [z.strictObject({ ok: z.literal(true), value: z.unknown() }),
    z.strictObject({ ok: z.literal(false), error: appErrorSchema })]);
const recordedSchema = z.strictObject({ status: z.literal('recorded') });
const acknowledgedSchema = z.strictObject({ status: z.literal('acknowledged') });
const campaignPage = z.strictObject({ items: campaignSummarySchema.array().max(100), cursor: idSchema.nullable() }).transform(({ items }) => items);

function failure(required: { code: AppError['code']; message: string }): Extract<Outcome<never>, { ok: false }> {
    return { ok: false, error: { ...required, retryable: false } };
}
/** A reply the app cannot read says so in plain words; what was wrong with it goes to the log. */
function unreadable({ detail }: { detail: string }) {
    console.warn('The server reply could not be read.', detail);
    return failure({ code: 'protocol_mismatch', message: 'The server sent a reply the app could not read.' });
}
function unavailable(): Outcome<never> {
    return failure({ code: 'unavailable', message: 'Agent operations are unavailable in this local sandbox' });
}

/** Config is an HTTP(S) origin only. No credential, query, fragment, or arbitrary path. */
const mediaPurgedSchema = z.strictObject({ purged: z.literal(true) });
function baseOrigin(required: { baseUrl: string }): Outcome<string> {
    try {
        if (required.baseUrl.length > 2048) return failure({ code: 'invalid_input', message: 'Server URL too long' });
        const url = new URL(required.baseUrl);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
            return failure({ code: 'invalid_input', message: 'Server URL must be an HTTP(S) origin' });
        }
        return { ok: true, value: url.origin };
    } catch { return failure({ code: 'invalid_input', message: 'Invalid server URL' }); }
}

/** What one request may take; a call that moves whole files states its own numbers. */
/** `unansweredExpires` marks a read that got no answer as `expired`, apart from the server's `unavailable` refusal. */
interface RequestLimits { readonly timeoutMs: number; readonly maxBytes: number; readonly unansweredExpires?: boolean }
const defaultLimits: RequestLimits = { timeoutMs: 15000, maxBytes: 262144 };
/** The first availability probe on a Mac compiles the speech helper. */
const voiceProbeLimits: RequestLimits = { timeoutMs: 120_000, maxBytes: 4096 };
/** Under Jini's 30 s wait, so a slow reply is recorded here before Jini gives up. */
const voiceLimits: RequestLimits = { timeoutMs: 28_000, maxBytes: 65536 };
// A full card can be 32 KiB. Seven fit in a 256 KiB owner response with the page envelope.
const approvalQueuePageSize = 7;
const approvalQueueSchema = z.object({ cursor: idSchema.nullable(), items: z.array(
    z.object(confirmationCardSchema.pick({ cardId: true, reviewTitle: true, expiresAt: true, decision: true }).shape),
).max(approvalQueuePageSize) });

/** A call that sends a file gets a minute plus the time its bytes need on a 1 Mbit/s uplink. */
function uploadLimits({ bytes }: { bytes: number }): RequestLimits {
    return { timeoutMs: Math.min(uploadRequestMaxMs, 60_000 + Math.ceil(bytes / (128 * 1024) * 1000)), maxBytes: defaultLimits.maxBytes };
}

/** Enforce the byte limit while streaming, including malformed UTF-8/JSON; always release the reader.
 * @complexity O(b) time/space, b <= maxBytes. Deadline stays active during consumption.
 */
async function readJson(required: { response: Response; maxBytes: number }): Promise<Outcome<unknown>> {
    if (!required.response.body) return unreadable({ detail: 'Missing server response' });
    try {
        const { text } = await readFetchResponseText({ response: required.response, maxResponseBytes: required.maxBytes, strictUtf8: true, result: 'details' });
        return { ok: true, value: JSON.parse(text) as unknown };
    } catch (error) {
        if (error instanceof ResponseLimitExceededError) return responseLimit(required);
        return unreadable({ detail: 'Malformed or interrupted server response' });
    }
}

/** A restored attachment needs its original bytes, including invalid UTF-8 or a BOM.
 * Jini's capped fetch reader returns decoded text. Keep the server's document limit here until
 * Jini exports a browser-compatible capped byte reader.
 */
async function readMediaContent({ response }: { response: Response }): Promise<Outcome<ArrayBuffer>> {
    if (!response.body) return { ok: true, value: new ArrayBuffer(0) };
    let bytes = 0;
    const bounded = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
            bytes += chunk.byteLength;
            if (bytes > chatDocumentMaxBytes) throw new ResponseLimitExceededError({ limitBytes: chatDocumentMaxBytes });
            controller.enqueue(chunk);
        },
    }));
    try {
        return { ok: true, value: await new Response(bounded).arrayBuffer() };
    } catch (error) {
        if (error instanceof ResponseLimitExceededError) return responseLimit({ maxBytes: chatDocumentMaxBytes });
        throw error;
    }
}

function responseLimit({ maxBytes }: { maxBytes: number }): Outcome<never> {
    return failure({ code: 'limit_exceeded', message: 'Server response exceeds ' + String(maxBytes / 1024) + ' KiB' });
}

/** Reads a successful non-JSON body, such as saved file bytes. Failures still arrive as envelopes. */
type ReadBody<T> = (required: { response: Response }) => Promise<Outcome<T>>;

/** Status and envelope must agree before a successful value is parsed by its owning validator. */
async function receive<T>(required: { response: Response; maxBytes: number; parse: (required: { input: unknown }) => Outcome<T>; read?: ReadBody<T> }): Promise<Outcome<T>> {
    if (required.response.status >= 300 && required.response.status < 400) {
        await required.response.body?.cancel();
        return unreadable({ detail: 'Server redirects are not permitted' });
    }
    if (required.read && required.response.ok) return required.read({ response: required.response });
    const body = await readJson(required);
    if (!body.ok) return body;
    const parsed = parseBoundary({ schema: envelope, input: body.value });
    if (!parsed.ok) return unreadable({ detail: 'Malformed server response envelope' });
    if (!parsed.value.ok) return parsed.value;
    if (!required.response.ok) return unreadable({ detail: 'HTTP status contradicts successful response' });
    return required.parse({ input: parsed.value.value });
}

type WireMethod = 'GET' | 'POST' | 'DELETE';
type RequestMethod = WireMethod | 'READ_POST';
const unknownWrite = 'Write response unavailable; outcome unknown.';
const noResponse = 'Server response unavailable';
const brokenResponse = 'Server response interrupted';

function interruptedRequest(required: { method: RequestMethod; aborted: boolean; ownerAborted: boolean; received: boolean; unansweredExpires?: boolean }) {
    if (required.method === 'READ_POST' && required.aborted && !required.ownerAborted) {
        return failure({ code: 'expired', message: 'Loading saved results timed out. Select Load to try again.' });
    }
    const readMessage = required.received ? brokenResponse : noResponse;
    const write = required.method === 'POST' || required.method === 'DELETE';
    if (required.unansweredExpires && !write && !required.ownerAborted) {
        return { ok: false as const, error: { code: 'expired' as const, message: readMessage, retryable: true } };
    }
    return failure({ code: required.ownerAborted ? 'cancelled' : 'unavailable', message: write ? withRefreshHint({ message: unknownWrite }) : readMessage });
}

function unclearWriteError({ code, status }: { code: AppError['code']; status: number }): boolean {
    if (code === 'limit_exceeded') return status !== 413;
    return code === 'protocol_mismatch' || code === 'unavailable';
}

/** A failed acknowledgement can follow a committed write. Classify it before formatting diagnostics
 * so assistant run reconciliation does not depend on the text shown to the owner.
 */
function transportResult<T>(required: { result: Outcome<T>; method: RequestMethod; status: number; aborted: boolean; ownerAborted: boolean; runStart: boolean; unansweredExpires?: boolean }): StudioStartResult<T> {
    const { result, method, status, runStart } = required;
    const acceptance = runStart ? { acceptanceUnknown: true as const } : {};
    if (required.aborted) return { ...interruptedRequest({ ...required, received: true }), ...acceptance };
    const write = method === 'POST' || method === 'DELETE';
    if (!result.ok && write && unclearWriteError({ code: result.error.code, status })) {
        return { ...result, error: { ...result.error, message: withRefreshHint({ message: result.error.message + ' ' + unknownWrite }) }, ...acceptance };
    }
    return status >= 500 ? { ...result, ...acceptance } : result;
}

/** Keep the incident quotable wherever an HTTP failure message is shown. */
function withIncident<T>(required: { result: StudioStartResult<T>; response: Response }): StudioStartResult<T> {
    const { result, response } = required;
    if (result.ok || response.status < 500) return result;
    const header = appErrorSchema.shape.incidentId.safeParse(response.headers.get('x-incident-id'));
    const incidentId = result.error.incidentId ?? (header.success ? header.data : undefined);
    if (!incidentId) return result;
    return { ...result, error: { ...result.error, incidentId, message: `${result.error.message} (Incident ID: ${incidentId})` } };
}

/** Raw uploads take precedence; serialization errors stay inside the request's try/catch. */
function requestBody(required: { body?: unknown; rawBody?: Blob }): string | Blob | undefined {
    return required.rawBody ?? (required.body === undefined ? undefined : JSON.stringify(required.body));
}

/** The deadline covers both fetch and body consumption, and an owner abort interrupts both. */
function beginRequest({ runtime, timeoutMs, signal, trace }: { runtime: StudioRuntime; timeoutMs: number; signal?: AbortSignal; trace?: StudioTrace }) {
    const correlationId = trace?.correlationId ?? runtime.ids.next({});
    const traceId = trace?.traceId ?? runtime.ids.next({});
    const controller = runtime.abort();
    const abort = (): void => controller.abort(signal?.reason);
    signal?.addEventListener('abort', abort, { once: true });
    const timer = runtime.timers.schedule({ delayMs: timeoutMs, callback: () => controller.abort(timeoutReason()) });
    return { correlationId, traceId, signal: controller.signal, finish() {
        runtime.timers.cancel({ handle: timer });
        signal?.removeEventListener('abort', abort);
        controller.abort();
    } };
}

/** One request with injected deadlines and tracing. Writes are never retried. Cookies are sent
 * only to the current browser origin; redirects cannot move authentication to another origin.
 * @complexity One HTTP call, O(b) bounded response; timeout 15s unless the call states its own, no retained request state.
 */
async function request<T>(required: {
    dependencies: Connected; origin: Outcome<string>; path: string; method: RequestMethod; body?: unknown; rawBody?: Blob;
    signal?: AbortSignal; trace?: StudioTrace; limits?: RequestLimits; parse: (required: { input: unknown }) => Outcome<T>; read?: ReadBody<T>;
}): Promise<StudioStartResult<T>> {
    if (!required.origin.ok) return required.origin;
    if (required.signal?.aborted) return failure({ code: 'cancelled', message: 'Request cancelled' });
    const { timeoutMs, maxBytes } = required.limits ?? defaultLimits;
    const { correlationId, traceId, signal, finish } = beginRequest({ runtime: required.dependencies.runtime, timeoutMs, signal: required.signal, trace: required.trace });
    const method = required.method === 'READ_POST' ? 'POST' : required.method;
    const interruption = () => ({ method: required.method, aborted: signal.aborted, ownerAborted: required.signal?.aborted ?? false,
        unansweredExpires: required.limits?.unansweredExpires });
    const runStart = required.path === '/api/runs';
    let outcome = 'unavailable';
    let startDispatched = false;
    try {
        const url = new URL(required.path, required.origin.value);
        const body = requestBody(required);
        startDispatched = runStart;
        const response = await required.dependencies.fetch(url, {
            method, credentials: 'same-origin', redirect: 'manual', signal,
            headers: { accept: 'application/json', 'content-type': required.rawBody ? 'application/octet-stream' : 'application/json', 'x-correlation-id': correlationId,
                'x-trace-id': traceId, 'idempotency-key': correlationId },
            body,
        });
        const received = await receive({ response, maxBytes, parse: required.parse, read: required.read });
        const result = transportResult({ ...interruption(), result: received, status: response.status, runStart });
        outcome = result.ok ? 'succeeded' : result.error.code;
        return withIncident({ result, response });
    } catch {
        const result = interruptedRequest({ ...interruption(), received: false });
        outcome = result.error.code;
        return { ...result, ...(startDispatched && { acceptanceUnknown: true as const }) };
    } finally {
        finish();
        // A list asked for before this write may not show it.
        if (changesLists(required)) required.dependencies.sharedReads.clear();
        try { required.dependencies.observer.observe({ operation: 'studio.http.' + method.toLowerCase(), outcome, correlationId, traceId }); }
        catch { /* Diagnostics cannot replace the operation result. */ }
    }
}

/** Writes that can add, remove or connect something in the shared lists. Reads sent as POST and usage events cannot. */
function changesLists({ method, path }: { method: RequestMethod; path: string }): boolean {
    return method !== 'GET' && method !== 'READ_POST' && /^\/api\/(?:addons|tools|connectors)\//.test(path);
}

/** Slide pictures and exported files travel in the reply, and Chrome draws an export slide by slide. */
const officeLimits: RequestLimits = { timeoutMs: 300_000, maxBytes: officePayloadMaxBytes };
/** Opening a plugin page checks the installed plugins first, which a busy computer can take far longer than 15 s to do. */
const pluginPageLimits: RequestLimits = { timeoutMs: 60_000, maxBytes: defaultLimits.maxBytes, unansweredExpires: true };
/** Inert owner transport; poll cursors for incremental text, activity and terminal evidence.
 * No sample fallback and no automatic write retries.
 * @example createHttpStudioApi({ baseUrl: location.origin, fetch, runtime, observer });
 * @complexity O(1) construction; each snapshot/answer has one bounded request, no retries.
 */
export function createHttpStudioApi(dependencies: Dependencies): StudioApiPort {
    const sharedReads = createSharedReads({ abort: dependencies.runtime.abort });
    const required: Connected = { ...dependencies, sharedReads };
    const origin = baseOrigin(required);
    const toolOperations = required.toolOperations ?? createStudioToolOperations();
    const action = <T>(input: { name: string; input: unknown; schema: z.ZodType<T>; target?: string; signal?: AbortSignal; trace?: StudioTrace }) =>
        toolOperations.run({ ...input, api, runtime: required.runtime });
    const readSettings: NonNullable<StudioApiPort['settings']> = input => request({ dependencies: required, origin,
        path: '/api/assistant/settings' + settingsQuery(input), method: 'GET', signal: input.signal, trace: input.trace,
        parse: value => parseBoundary({ schema: assistantSettingsStatusSchema, input: value.input }) });
    const api: StudioApiPort = {
        toolOperations, sharedReads,
        localAccess: {
            read: ({ signal }) => request({ dependencies: required, origin, path: localAccessPath, method: 'GET', signal,
                parse: value => parseBoundary({ schema: localAccessStatusSchema, input: value.input }) }),
            lock: () => request({ dependencies: required, origin, path: localAccessPath, method: 'POST', body: { localAccess: 'locked' },
                parse: value => parseBoundary({ schema: localAccessLockSchema, input: value.input }) }),
            requestOpen: () => action({ name: localAccessSetTool, input: { localAccess: 'open' }, schema: localAccessStatusSchema }),
        },
        diagnosticRetention: {
            read: ({ signal }) => request({ dependencies: required, origin, path: diagnosticRetentionPath, method: 'GET', signal,
                parse: value => parseBoundary({ schema: diagnosticRetentionViewSchema, input: value.input }) }),
            write: body => request({ dependencies: required, origin, path: diagnosticRetentionPath, method: 'POST', body,
                parse: value => parseBoundary({ schema: diagnosticRetentionViewSchema, input: value.input }) }),
        },
        databaseBackup: {
            read: ({ signal }) => request({ dependencies: required, origin, path: databaseBackupPath, method: 'GET', signal,
                parse: value => parseBoundary({ schema: databaseBackupViewSchema, input: value.input }) }),
            write: body => request({ dependencies: required, origin, path: databaseBackupPath, method: 'POST', body,
                parse: value => parseBoundary({ schema: databaseBackupViewSchema, input: value.input }) }),
        },
        diagnosticExport: {
            read: ({ signal }) => request({ dependencies: required, origin, path: diagnosticExportPath, method: 'GET', signal,
                parse: value => parseBoundary({ schema: diagnosticExportViewSchema, input: value.input }) }),
            write: body => request({ dependencies: required, origin, path: diagnosticExportPath, method: 'POST', body,
                parse: value => parseBoundary({ schema: diagnosticExportViewSchema, input: value.input }) }),
            storeCredential: body => request({ dependencies: required, origin, path: diagnosticExportCredentialPath, method: 'POST', body,
                parse: value => parseBoundary({ schema: diagnosticExportCredentialReceiptSchema, input: value.input }) }),
        },
        usageSharing: {
            read: ({ signal }) => request({ dependencies: required, origin, path: usageSharingPath, method: 'GET', signal,
                parse: value => parseBoundary({ schema: productUsageSettingsSchema, input: value.input }) }),
            write: ({ enabled }) => action({ name: 'om_usage_sharing_set', input: { enabled }, schema: productUsageSettingsSchema }),
        },
        browserState: input => request({ dependencies: required, origin, path: '/api/browser/state', method: 'GET', signal: input.signal,
            parse: value => parseBoundary({ schema: browserOwnerStateSchema, input: value.input }) }),
        calendarPage: input => request({ dependencies: required, origin, path: '/api/addons/v1/calendar-page', method: 'GET', signal: input.signal,
            limits: pluginPageLimits, parse: value => parseBoundary({ schema: calendarPageSchema, input: value.input }) }),
        schedulerPage: input => request({ dependencies: required, origin, path: '/api/addons/v1/scheduler-page', method: 'GET', signal: input.signal,
            limits: pluginPageLimits, parse: value => parseBoundary({ schema: schedulerPageSchema, input: value.input }) }),
        officePage: input => request({ dependencies: required, origin, path: '/api/addons/v1/office-page', method: 'GET',
            signal: input.signal, limits: pluginPageLimits, parse: value => parseBoundary({ schema: officePageSchema, input: value.input }) }),
        // Previews use POST for their drafts. Spreadsheet parts also stage or commit a write.
        async officeCommand({ name, input, signal }) {
            const method = name === 'sheet.patch_part' ? 'POST' : 'READ_POST';
            const result = await request({ dependencies: required, origin, path: '/api/addons/v1/office-command', method,
                body: { name, input }, signal, limits: officeLimits, parse: value => parseBoundary({ schema: officeReplySchema, input: value.input }) });
            if (result.ok || result.error.code !== 'expired' || method === 'POST') return result;
            return failure({ code: 'expired', message: 'The slides did not answer within five minutes (' + name + '). Try again.' });
        },
        browserBackends: input => request({ dependencies: required, origin, path: '/api/browser/backends', method: 'GET', signal: input.signal,
            parse: value => parseBoundary({ schema: browserBackendListSchema, input: value.input }) }),
        browserBackend: input => request({ dependencies: required, origin, path: '/api/browser/backend?pluginId=' + encodeURIComponent(input.pluginId), method: 'GET', signal: input.signal,
            parse: value => parseBoundary({ schema: browserBackendFormSchema, input: value.input }) }),
        browserCommand: input => action({ ...input, ...browserAction({ command: input.command }) }),
        audienceEmails: ({ subjectIds, signal }) => request({ dependencies: required, origin, path: '/api/audience/emails', method: 'READ_POST',
            body: { subjectIds }, signal, parse: value => parseBoundary({ schema: audienceEmailsSchema, input: value.input }) }),
        setLeadStage: ({ request: stage, ...options }) => {
            const parsed = parseBoundary({ schema: leadStageRequestSchema, input: stage });
            return parsed.ok ? action({ ...options, name: 'om_leads_set_stage', input: parsed.value,
                schema: leadDisplaySchema.refine(lead => lead.leadId === stage.leadId && lead.stage === stage.to && lead.revision === stage.expectedRevision + 1) }) : Promise.resolve(parsed);
        },
        tokenPaste: input => addonWrite({ dependencies: required, origin, ...input, path: '/api/addons/v1/integrations/token-paste', schema: tokenPasteSchema.response, inputSchema: tokenPasteSchema.request }),
        voice: {
            availability: ({ language }) => request({ dependencies: required, origin, method: 'GET', limits: voiceProbeLimits,
                path: voiceAvailabilityPath + (language ? '?language=' + encodeURIComponent(language) : ''),
                parse: value => parseBoundary({ schema: voiceAvailabilitySchema, input: value.input }) }),
            // A read that is a POST only for its audio: no "outcome unknown" wording, and never retried.
            transcribe: body => request({ dependencies: required, origin, path: voiceTranscribePath, method: 'READ_POST', body, limits: voiceLimits,
                parse: value => parseBoundary({ schema: voiceTranscriptSchema, input: value.input }) }),
        },
        async captureEvent(input) {
            const event = captureEventSchema.safeParse(input.event);
            if (!event.success || event.data.kind === 'trace') return failure({ code: 'invalid_input', message: 'Invalid browser event' });
            return request({ dependencies: required, origin, path: '/api/dev/events', method: 'POST', body: event.data, signal: input.signal,
                parse: value => parseBoundary({ schema: recordedSchema, input: value.input }) });
        },
        recentEvents: input => request({ dependencies: required, origin, path: '/api/dev/events', method: 'GET', signal: input.signal,
            parse: value => parseBoundary({ schema: recentEventsSchema, input: value.input }) }),
        memory: input => request({ dependencies: required, origin, path: memoryPath + (input.panelOpen ? '?panel=open' : ''), method: 'GET', signal: input.signal,
            parse: value => parseBoundary({ schema: memorySnapshotSchema, input: value.input }) }),
        async tool(input) {
            const call = parseBoundary({ schema: toolCallSchema, input: input.call });
            if (!call.ok) return call;
            const body = input.runId || input.frontendSessionId ? { call: call.value, runId: input.runId, frontendSessionId: input.frontendSessionId, watchToken: input.watchToken } : call.value;
            const common = { dependencies: required, origin, signal: input.signal, trace: input.trace, parse: parseToolReceipt };
            if (!input.runId && !input.frontendSessionId) {
                const connector = requestConnectorTool({ name: call.value.name, input: call.value.input, common });
                if (connector) return connector;
            }
            const method = readOnlyTools.has(call.value.name) ? 'READ_POST' : 'POST';
            return request({ ...common, path: '/api/tools/call', method, body });
        },
        // A direct read: a failed status check must not become an unconfirmed operation to review.
        syncProblems: input => api.tool!({ call: { name: 'om_measure_results', input: {}, operationId: required.runtime.ids.next({}) }, signal: input.signal })
            .then(syncProblemsOutput),
        operation: input => addonRead({ dependencies: required, origin, path: '/api/tools/operations/' + encodeURIComponent(input.operationId), schema: toolOperationSchema,
            querySchema: z.strictObject({}), query: {}, signal: input.signal, trace: input.trace }).then(result => {
                if (!result.ok) return result;
                return result.value.operationId === input.operationId && isSafeUiValue({ value: result.value, maxCharacters: 262144 }) ? result
                    : failure({ code: 'protocol_mismatch', message: 'Operation identity or display data rejected' });
            }),
        connectorGrants: {
            list: input => request({ dependencies: required, origin, path: connectorGrantsPath, method: 'GET', signal: input.signal,
                parse: value => parseBoundary({ schema: connectorGrantListSchema, input: value.input }) }),
            revoke: ({ operationId, signal }) => request({ dependencies: required, origin, path: connectorGrantsPath, method: 'POST',
                body: { operationId }, signal, parse: value => parseBoundary({ schema: connectorGrantRevokedSchema, input: value.input }) }),
        },
        approvalQueue: input => addonRead({ dependencies: required, origin, path: '/api/safety/approvals', schema: approvalQueueSchema,
            querySchema: pageQuerySchema, query: { limit: approvalQueuePageSize, cursor: input.cursor }, signal: input.signal }),
        approvalCard: input => request({ dependencies: required, origin, path: '/api/safety/approvals/' + encodeURIComponent(input.cardId), method: 'GET', signal: input.signal, trace: input.trace,
            parse: value => parseBoundary({ schema: confirmationCardSchema, input: value.input }) }),
        budgetAlerts: {
            read: input => addonRead({ dependencies: required, origin, path: '/api/addons/v1/budget-alerts', schema: budgetAlertSettingsSchema, querySchema: z.strictObject({}), query: {}, signal: input.signal }),
            setSwitch: input => action({ name: 'om_budget_alerts_set', input: input.request, schema: budgetAlertSettingsSchema, signal: input.signal }),
            setLink: input => addonWrite({ dependencies: required, origin, ...input, path: '/api/addons/v1/budget-alerts/link', schema: budgetAlertSettingsSchema, inputSchema: budgetAlertLinkSchema }),
        },
        diagnostics: origin.ok ? createObservabilityClient({ baseUrl: new URL('/api/observability/data', origin.value).href,
            // Pinned to GET: this client only reads, and the write parity gate relies on that.
            fetch: (url, init) => dependencies.fetch(url, { ...init, method: 'GET', credentials: 'same-origin', redirect: 'error',
                signal: AbortSignal.timeout(defaultLimits.timeoutMs) }),
        }) : undefined,
        observability: {
            summary: input => addonRead({ dependencies: required, origin, path: observabilitySummaryPath, schema: observabilitySummarySchema, querySchema: observabilitySummaryQuerySchema, query: { window: input.window, appVersion: input.appVersion, since: input.since, until: input.until }, signal: input.signal }),
            trace: input => addonRead({ dependencies: required, origin, path: observabilityTracesPath + '/' + encodeURIComponent(input.traceId), schema: traceDetailSchema, querySchema: z.strictObject({}), query: {}, signal: input.signal }),
        },
        acknowledgeAlert: ({ noticeId, ...options }) => action({ ...options, name: 'om_alerts_acknowledge', input: { noticeId }, schema: acknowledgedSchema }),
        async acknowledgeSurface(input) {
            const result = parseBoundary({ schema: surfaceAcknowledgementSchema, input: input.result });
            if (!result.ok) return result;
            return request({ dependencies: required, origin, path: '/api/runs/' + encodeURIComponent(result.value.runId) + '/surfaces', method: 'POST', body: result.value, trace: input.trace,
                parse: value => parseBoundary({ schema: recordedSchema, input: value.input }) });
        },
        addons: {
            packageFiles: input => addonRead({ dependencies: required, origin, path: '/api/addons/v1/package-files', schema: addonPackageFilesSchema, querySchema: addonPackageFilesQuerySchema, ...input }),
            conversionSettings: input => addonRead({ dependencies: required, origin, path: '/api/addons/v1/integrations/conversion-settings', schema: conversionSettingsStatusSchema, querySchema: setConversionSettingsSchema.pick({ pluginId: true }), query: { pluginId: input.pluginId }, signal: input.signal, trace: input.trace }),
            mailProviderSettings: input => addonRead({ dependencies: required, origin, path: '/api/addons/v1/provider-settings/mail', schema: mailProviderSettingsSchema, querySchema: z.strictObject({}), query: {}, signal: input.signal, trace: input.trace }),
            setOAuthClient: input => addonWrite({ dependencies: required, origin, ...input, path: '/api/addons/v1/integrations/oauth/client', schema: oauthClientStatusSchema, inputSchema: oauthClientSetSchema }),
            oauthStatus: input => addonRead({ dependencies: required, origin, path: '/api/addons/v1/integrations/oauth/status', schema: pluginOAuthStatusSchema, querySchema: oauthStatusQuerySchema, ...input }),
            setPluginSecret: input => addonWrite({ dependencies: required, origin, ...input, path: '/api/addons/v1/integrations/plugin-secret', schema: pluginSecretStatusSchema, inputSchema: pluginSecretSaveSchema }),
            pluginSecretStatus: input => addonRead({ dependencies: required, origin, path: '/api/addons/v1/integrations/plugin-secret', schema: pluginSecretStatusSchema, querySchema: pluginSecretQuerySchema, query: { pluginId: input.pluginId }, signal: input.signal, trace: input.trace }),
            list: input => addonRead({ share: true, dependencies: required, origin, path: '/api/addons/v1/packages', schema: addonListSchema, querySchema: addonListRequestSchema, ...input }),
            integrations: input => addonRead({ share: true, dependencies: required, origin, path: '/api/addons/v1/integrations', schema: integrationListSchema, querySchema: pageQuerySchema, ...input }),
            connect: input => addonWrite({ dependencies: required, origin, ...input, path: '/api/addons/v1/integrations/token', schema: integrationSummarySchema, inputSchema: connectIntegrationTokenSchema }),
        },
        snapshot: input => request({ dependencies: required, origin, path: '/api/studio/snapshot', method: 'GET', signal: input.signal, trace: input.trace, parse: parseStudioSnapshot }),
        campaigns: {
            list: ({ signal }) => request({ dependencies: required, origin, method: 'GET', path: '/api/campaigns?limit=100', signal,
                parse: value => parseBoundary({ schema: campaignPage, input: value.input }) }),
            get: ({ id, signal }) => request({ dependencies: required, origin, method: 'GET', path: '/api/campaigns/' + encodeURIComponent(id), signal,
                parse: value => parseBoundary({ schema: campaignDetailSchema.refine(item => item.id === id), input: value.input }) }),
        },
        approvalSession: ({ signal }) => request({ dependencies: required, origin, path: '/api/safety/approval-session',
            method: 'GET', signal, parse: value => parseBoundary({ schema: z.strictObject({ signedIn: z.boolean() }), input: value.input }) }),
        async approve(input) {
            const response = parseBoundary({ schema: approvalResponseSchema, input: input.response });
            if (!response.ok) return response;
            return request({ dependencies: required, origin, path: '/api/safety/approvals/' + encodeURIComponent(response.value.cardId) + '/answer',
                method: 'POST', body: response.value, signal: input.signal, trace: input.trace, parse: value => parseBoundary({ schema: recordedSchema, input: value.input }) });
        },
        media: {
            upload: ({ signal, ...body }) => request({ dependencies: required, origin, path: '/api/media/upload', method: 'POST', body, signal, limits: uploadLimits({ bytes: body.dataBase64.length }),
                parse: value => parseBoundary({ schema: mediaItemSchema, input: value.input }) }),
            list: input => request({ dependencies: required, origin, method: 'GET', signal: input.signal, parse: value => parseBoundary({ schema: mediaPageSchema, input: value.input }),
                path: '/api/media?limit=100&status=' + input.status + (input.cursor ? '&cursor=' + encodeURIComponent(input.cursor) : '') }),
            contentUrl: input => '/api/media/' + encodeURIComponent(input.id) + '/content',
            content: ({ id, signal }) => request({ dependencies: required, origin, method: 'GET', signal, path: '/api/media/' + encodeURIComponent(id) + '/content',
                parse: () => failure({ code: 'protocol_mismatch', message: 'Expected file bytes' }),
                read: readMediaContent }),
            saveDetails: input => action({ ...input, name: 'om_media_update_details', input: { assetId: input.id, details: input.details }, schema: mediaItemSchema.refine(item => item.id === input.id) }),
            restore: input => action({ ...input, name: 'om_media_restore', input: { assetId: input.id }, schema: mediaItemSchema.refine(item => item.id === input.id && item.status === 'active') }),
            purge: input => action({ ...input, name: 'om_media_purge', input: { assetId: input.id }, schema: mediaPurgedSchema }),
        },
        attachments: {
            async upload(input) {
                const uploadKind = chatUploadKind({ name: input.file.name });
                const kind = uploadKind === 'media' ? 'image' : 'file';
                const file = chatAttachmentSchema.safeParse({ path: 'upload', name: input.file.name, size: input.file.size, kind });
                if (!file.success) return failure({ code: 'invalid_input', message: 'Invalid attachment.' });
                const batch = input.batchId === undefined ? '' : '&batch=' + encodeURIComponent(input.batchId);
                const path = '/api/attachments?name=' + encodeURIComponent(file.data.name) + batch + (uploadKind === 'document' ? '&kind=document' : '');
                return request({ dependencies: required, origin, path,
                    method: 'POST', rawBody: input.file, signal: input.signal, trace: input.trace, limits: uploadLimits({ bytes: input.file.size }),
                    parse: value => parseBoundary({ schema: chatAttachmentSchema.refine(ref => ref.kind === kind), input: value.input }) });
            },
            async uploadFolder(input) {
                const parsed = addonUploadSchema.safeParse(input.upload);
                const identity = addonAttachmentRefSchema.shape.name.safeParse(input.name);
                if (parsed.data?.kind !== 'files' || !identity.success) return failure({ code: 'invalid_input', message: 'Invalid package attachment.' });
                const rawBody = new Blob([JSON.stringify(parsed.data)]);
                if (rawBody.size > addonFolderJsonMaxBytes) return failure({ code: 'limit_exceeded', message: 'Folder exceeds the upload limit.' });
                return request({ dependencies: required, origin, path: '/api/attachments?name=' + encodeURIComponent(identity.data) + '&kind=files', method: 'POST',
                    rawBody, signal: input.signal, limits: uploadLimits({ bytes: rawBody.size }), parse: ({ input: value }) => {
                        const ref = z.object({ path: idSchema, name: addonAttachmentRefSchema.shape.name, kind: z.enum(['file', 'files']) }).safeParse(value);
                        return ref.success ? { ok: true, value: { id: ref.data.path, name: ref.data.name } } : failure({ code: 'protocol_mismatch', message: 'Invalid package attachment.' });
                    } });
            },
            rollback: input => request({ dependencies: required, origin, path: '/api/attachments', method: 'DELETE',
                body: { batchId: input.batchId, paths: [] }, signal: input.signal,
                parse: value => parseBoundary({ schema: z.strictObject({ rolledBack: z.literal(true) }), input: value.input }) }),
        },
        async start(input) {
            const parsed = assistantRunRequestSchema.safeParse({ prompt: input.message.text, typed: input.typed, attachments: input.attachments, conversationId: input.conversationId, frontendSessionId: input.frontendSessionId, frontendBindToken: input.frontendBindToken, excludedAgentPluginIds: input.excludedAgentPluginIds, watch: input.watch, screen: input.screen, replyLength: input.replyLength });
            if (!parsed.success) return failure({ code: 'invalid_input', message: assistantRunRequestError({ error: parsed.error }) });
            const trace = { correlationId: 'om-chat-send-' + input.message.id, traceId: input.trace?.traceId ?? required.runtime.ids.next({}) };
            return request({ dependencies: required, origin, path: '/api/runs', method: 'POST', body: parsed.data, signal: input.signal, trace,
                parse: value => {
                    const receipt = parseBoundary({ schema: runReceiptSchema, input: value.input });
                    return receipt.ok ? receipt : failure({ code: 'protocol_mismatch', message: 'Invalid run receipt' });
                } });
        },
        runStatus: input => readRunStatus({ dependencies: required, origin, runId: input.runId, after: input.after ?? 0, trace: input.trace, signal: input.signal ?? required.runtime.abort().signal }),
        events: input => pollEvents({ dependencies: required, origin, ...input }),
        cancel: ({ runId, reason, ...options }) => reason === 'owner'
            ? action({ ...options, name: 'om_runs_cancel', target: runId, input: { runId }, schema: cancellationSchema.refine(receipt => receipt.runId === runId) })
            : Promise.resolve(failure({ code: 'expired', message: 'Run observation expired' })),
        forkConversation: seed => action({ name: 'om_conversations_create', input: { seed }, schema: conversationSchema.shape.conversation }),
        renameConversation: input => action({ ...input, name: 'om_conversation_rename', input: { conversationId: input.conversationId, title: input.title },
            schema: conversationSchema.shape.conversation.refine(summary => summary.conversationId === input.conversationId) }),
        deleteConversation: input => action({ ...input, name: 'om_conversations_delete', input: { conversationId: input.conversationId }, schema: z.strictObject({ deleted: z.literal(true) }) }),
        moveConversation: async ({ conversationId, move, trace }) => {
            const parsed = parseBoundary({ schema: conversationMoveSchema, input: { conversationId, move } });
            return parsed.ok ? action({ name: 'om_conversation_move', input: parsed.value, trace, schema: z.strictObject({ moved: z.literal(true) }) }) : parsed;
        },
        conversations: input => request({ dependencies: required, origin, path: '/api/conversations?limit=25' + (input.cursor ? '&cursor=' + encodeURIComponent(input.cursor) : '') + (input.query ? '&query=' + encodeURIComponent(input.query) : '') + (input.disposition ? '&disposition=' + encodeURIComponent(input.disposition) : ''), method: 'GET', signal: input.signal, trace: input.trace,
            parse: value => parseBoundary({ schema: conversationListSchema, input: value.input }) }),
        conversation: input => request({ dependencies: required, origin, path: '/api/conversations/' + encodeURIComponent(input.conversationId) + '?limit=100' + (input.cursor ? '&cursor=' + encodeURIComponent(input.cursor) : ''), method: 'GET', signal: input.signal, trace: input.trace,
            parse: value => parseBoundary({ schema: conversationSchema, input: value.input }) }),
        workspaceLanguage: ({ signal, trace }) => request({ dependencies: required, origin, path: workspaceLanguagePath, method: 'GET', signal, trace,
            parse: value => parseBoundary({ schema: workspaceLanguageSchema, input: value.input }) }),
        async setWorkspaceLanguage({ locale, signal, trace }) {
            const parsed = parseBoundary({ schema: workspaceLanguageSchema, input: { locale } });
            if (!parsed.ok) return parsed;
            return action({ name: 'om_workspace_language_set', input: parsed.value, signal, trace, schema: workspaceLanguageSchema });
        },
        settings: readSettings,
        async setSettings({ settings, ifUnset, behaviorOnly, ...options }) {
            const parsed = parseBoundary({ schema: assistantSettingsSchema, input: settings });
            if (!parsed.ok) return parsed;
            const write = Object.fromEntries(Object.entries({ ...parsed.value, ifUnset, behaviorOnly }).filter(([, value]) => value !== undefined));
            const saved = await action({ ...options, name: 'om_assistant_settings_set', target: ifUnset ? 'default' : undefined,
                input: write, schema: assistantSettingsStatusSchema });
            return saved.ok && !saved.value.runtimes ? readSettings(options) : saved;
        },
        async acknowledgeNavigation() { return unavailable(); },
    };
    return api;
}

const browserSettingsReceipt = z.union([browserOwnerStateSchema.shape.settings, z.strictObject({ saved: z.literal(true) })]).transform(() => null);
function browserAction({ command }: { command: BrowserCommand }): { name: 'om_browser_settings' | 'om_browser_handoff'; input: unknown; schema: z.ZodType<null> } {
    switch (command.kind) {
        case 'backend': return { name: 'om_browser_settings', input: { op: 'set_backend', ...command.body }, schema: browserSettingsReceipt };
        case 'sites': return { name: 'om_browser_settings', input: { op: 'set_site', url: command.body.url, mode: command.body.mode === 'allow' ? 'remove' : command.body.mode }, schema: browserSettingsReceipt };
        case 'handoff': return { name: 'om_browser_handoff', input: { op: 'request', tabId: command.body.tabId, reason: 'manual' },
            schema: z.strictObject({ tabId: z.literal(command.body.tabId), state: z.literal('waiting_for_user') }).transform(() => null) };
    }
}

/** `prefer` asks the server to probe a CLI the picker is waiting on. */
function settingsQuery({ refresh, prefer }: { refresh?: boolean; prefer?: string }): string {
 const query = new URLSearchParams({ ...(refresh ? { refresh: 'true' } : {}), ...(prefer ? { prefer } : {}) }).toString();
 return query && '?' + query;
}
const runReceiptSchema = z.strictObject({ runId: idSchema, status: z.enum(['requested', 'pending']), expiresAt: epochSchema,
 conversationId: idSchema.optional(), mode: z.enum(['sandbox', 'model', 'cli']).optional() });
const cancellationSchema = z.strictObject({ runId: idSchema, status: z.enum(['requested', 'cancelled']) });
const runPageSchema = z.strictObject({ runId: idSchema, status: z.enum(['running', 'completed', 'cancelled', 'interrupted']), events: z.array(runEventSchema).max(128), usage: assistantUsageSchema.optional() });

/** Validate a full page before yielding anything; malformed/foreign/gapped pages leak no partial UI. */
function checkedRunPage(required: { input: unknown; runId: string; after: number }): Outcome<z.infer<typeof runPageSchema>> {
 const parsed = parseBoundary({ schema: runPageSchema, input: required.input });
 if (!parsed.ok) return parsed;
 let sequence = required.after;
 if (parsed.value.runId !== required.runId) return failure({ code: 'protocol_mismatch', message: 'Different run returned' });
 for (const event of parsed.value.events) {
  if (event.runId !== required.runId || event.sequence !== ++sequence) return failure({ code: 'protocol_mismatch', message: 'Run event cursor mismatch' });
 }
 const last = parsed.value.events.at(-1)?.kind;
 const expected = { completed: 'ended', cancelled: 'cancelled', interrupted: 'error', running: null }[parsed.value.status];
 if (expected && last !== expected) return failure({ code: 'protocol_mismatch', message: 'Run page lacks terminal evidence' });
 return parsed;
}
type PollInput = { dependencies: Connected; origin: Outcome<string>; runId: string; after: number; signal: AbortSignal; trace?: StudioTrace };
/** One cursor stream, bounded by the run deadline/session cancellation; <=8,192 unique events.
 * Poll interval 1s, no retry of failed pages; every request retains the transport's 15s deadline.
 */
async function* pollEvents(required: PollInput): AsyncIterable<RunEventDelivery> {
 let after = required.after;
 while (!required.signal.aborted) {
  const page = await requestRunPage({ ...required, after });
  if (!page.ok) { yield* observedPollingFailure({ result: page, signal: required.signal }); return; }
  yield* pageDeliveries({ events: page.value.events });
  after = page.value.events.at(-1)?.sequence ?? after;
  if (page.value.status !== 'running') return;
  const next = await waitForRunPage({ ...required, after });
  if (!next.ok) { yield next; return; }
 }
}

function requestRunPage(required: PollInput): Promise<Outcome<z.infer<typeof runPageSchema>>> {
 return request({ ...required, path: '/api/runs/' + encodeURIComponent(required.runId) + '/events?after=' + required.after, method: 'GET',
  parse: value => checkedRunPage({ input: value.input, runId: required.runId, after: required.after }) });
}

/** Owner cancellation ends observation without presenting an error from the interrupted request. */
function* observedPollingFailure(required: { result: Outcome<never>; signal: AbortSignal }): Generator<Outcome<never>> {
 if (!required.signal.aborted) yield required.result;
}

/** Preserve the event cap and injected interval; an expected owner abort is not a transport failure. */
async function waitForRunPage(required: PollInput): Promise<Outcome<void>> {
 if (required.after >= 8192) return failure({ code: 'limit_exceeded', message: 'Run event limit exceeded' });
 try { await required.dependencies.runtime.timers.wait({ delayMs: 1000, signal: required.signal }); }
 catch {
  if (!required.signal.aborted) return failure({ code: 'unavailable', message: 'Run polling interrupted' });
 }
 return { ok: true, value: undefined };
}

/** Validate once and use the same request address for concurrent readers. */
async function addonRead<T>(required: { dependencies: Connected; origin: Outcome<string>; path: string; schema: z.ZodType<T>; querySchema: z.ZodType; query: unknown; signal?: AbortSignal; trace?: StudioTrace; share?: true }): Promise<Outcome<T>> {
    const query = parseBoundary({ schema: required.querySchema, input: required.query });
    if (!query.ok) return query;
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(query.value as Record<string, unknown>)) if (value !== undefined) search.set(key, String(value));
    const path = required.path + '?' + search;
    const run = ({ signal }: { signal?: AbortSignal }) => request({ ...required, path, signal, method: 'GET',
        parse: input => parseBoundary({ schema: required.schema, input: input.input }) });
    return required.share ? required.dependencies.sharedReads.read({ key: path, signal: required.signal, run }) : run(required);
}
/** Owner mutations are validated before dispatch; plaintext is never copied into diagnostics. */
async function addonWrite<T>(required: { dependencies: Connected; origin: Outcome<string>; path: string; schema: z.ZodType<T>; inputSchema: z.ZodType; request: unknown; signal?: AbortSignal; trace?: StudioTrace }): Promise<Outcome<T>> {
    const body = parseBoundary({ schema: required.inputSchema, input: required.request });
    if (!body.ok) return failure({ code: 'invalid_input', message: 'Invalid add-on request' });
    return request({ dependencies: required.dependencies, origin: required.origin, path: required.path, method: 'POST',
        body: body.value, signal: required.signal, trace: required.trace,
        parse: input => parseBoundary({ schema: required.schema, input: input.input }) });
}

/** Intermediate pages of a completed run say running. Drain nonempty pages, <=8,192 events/128 pages,
 * before returning status; an empty running page is the current head. No polling or write.
 * @complexity O(n) bounded events, O(128) page space; existing per-request deadlines apply.
 */
async function readRunStatus(required: PollInput): Promise<Outcome<Omit<z.infer<typeof runPageSchema>, 'events'>>> {
 let after = required.after, pages = 0;
 while (after < 8192 && pages++ < 128) {
  const page = await requestRunPage({ ...required, after });
  if (!page.ok) return page;
  if (page.value.status !== 'running' || page.value.events.length === 0) return { ok: true, value: { runId: required.runId, status: page.value.status, usage: page.value.usage } };
  after = page.value.events.at(-1)!.sequence;
 }
 return failure({ code: 'limit_exceeded', message: 'Run status exceeds the event bound' });
}

/** Every event but the page's last says more follow at once, so the consumer renders the page once. */
function* pageDeliveries(required: { events: readonly import('@open-marketing/contracts').RunEvent[] }): Generator<RunEventDelivery> {
 for (const [index, event] of required.events.entries()) {
  yield index < required.events.length - 1 ? { ok: true, value: event, more: true } : { ok: true, value: event };
 }
}


function parseToolReceipt({ input }: { input: unknown }) {
    const result = parseBoundary({ schema: toolResultSchema, input });
    return result.ok ? result : failure({ code: 'protocol_mismatch', message: 'Invalid tool response' });
}

function syncProblemsOutput(reply: Outcome<unknown>) {
    if (!reply.ok) return reply;
    const result = toolResultSchema.safeParse(reply.value);
    return parseBoundary({ schema: syncProblemListSchema, input: result.success && result.data.status === 'completed' ? result.data.output : undefined });
}

function requestConnectorTool({ name, input, common }: {
    name: string; input: unknown;
    common: { dependencies: Connected; origin: Outcome<string>; signal?: AbortSignal; trace?: StudioTrace; parse: typeof parseToolReceipt };
}) {
    switch (name) {
        case 'om_connectors_list': return request({ ...common, path: '/api/connectors/installed', method: 'GET' });
        case 'connect_connector': return request({ ...common, path: '/api/connectors/connect', method: 'POST', body: input });
        case 'om_connector_disconnect': return request({ ...common, path: '/api/connectors/disconnect', method: 'POST', body: input });
    }
}
