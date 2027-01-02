import { helperFailureForChat } from '../assistant-helper-status.js';
import { matchesRoute } from './route-match.js';
/** Owner-authenticated browser relay. It executes no DOM or business operation itself. */
import { z } from 'zod';
import type { SurfaceEmission, SurfaceExchangeStore } from '@jini-ai/core';
import { mcpUiSurfaceFrameSchema, watchCapability, studioPageToolIds, studioToolFailureText, watchMessageSchema, type WatchMessage } from '@open-marketing/contracts';
import { a2uiSurfacePayloadSchema, boundedJsonSchema, type ChatFailure, idSchema, parseBoundary, surfaceAcknowledgementSchema } from '@open-marketing/contracts';
import type { AssistantRunRequest, CallContext, ClockPort, IdPort, ObserverPort, Outcome, SurfaceAcknowledgement } from '@open-marketing/contracts';
import type { HttpRequest, HttpResponse } from '../ports.js';
import { prepareUiSurface, type UiFrontendPort } from '../ui-tools.js';
import type { AssistantEventReads } from '../assistant-event-reads.js';
import { createLiveChartSurfaces, surfaceHasChart } from '../chart-surfaces.js';
import { localFailure } from '../composition/local-auth.js';
import type { WorkspaceProjection } from '../om-tools/projection-invalidation.js';

type Schedule = (required: { delayMs: number; callback(): void }) => () => void;
type Session = { charts: ReturnType<typeof createLiveChartSurfaces>; id: string; token: string; context: CallContext; capabilities: ReadonlySet<string>; frames: { bytes: Uint8Array; runId?: string }[]; wake?: () => void; closed: boolean; close(): void };
type Binding = { session: Session; conversationId?: string; context: CallContext; expiresAt: number; completed: boolean; watch: boolean };
type ChartDelivery = { binding: Binding; sent: Extract<SurfaceAcknowledgement, { status: 'sent' }>;
    messages: readonly unknown[]; receipt?: SurfaceAcknowledgement };
type Pending = { binding: Binding; surfaceId?: string; finish(result: Outcome<unknown>): void };
const responseSchema = z.discriminatedUnion('ok', [
    z.strictObject({ invocationId: idSchema, ok: z.literal(true), output: boundedJsonSchema }),
    z.strictObject({ invocationId: idSchema, ok: z.literal(false), message: z.string().min(1).max(4096) }),
]);
/** Jini's refusal lists every page, which is too long for a tool error. The model gets the reason and where to look. */
function pageRefusal({ message }: { message: string }): Outcome<never> {
    const page = /^"([A-Za-z0-9/_-]{1,120})" is not a published page\./u.exec(message)?.[1];
    if (page !== undefined) return localFailure({ code: 'invalid_input', message: '"' + page + studioToolFailureText.page });
    // Forward only authored control refusals. Other frontend text may include page data.
    if (message === studioToolFailureText.localControlOnly || message === studioToolFailureText.localControlUnavailable
        || message === studioToolFailureText.localRunUnavailable) return localFailure({ code: 'invalid_input', message });
    const refusal = 'Browser refused the page action: ' + message;
    return /^Entity ".*" was not found on /su.test(message)
        ? { ok: false, error: { code: 'invalid_input', reason: 'not_found', message: refusal.slice(0, 1024), retryable: false } }
        : localFailure({ code: 'invalid_input', message: refusal });
}
/** One instance per server boot; session tokens never enter URLs, run events/history or telemetry. */
export interface FrontendSessions {
    readonly frontend: UiFrontendPort;
    connectorSignIn(required: { context: CallContext; authUrl: string }): Promise<void>;
    addonsChanged(required: { context: CallContext }): void;
    projectionChanged(required: { context: CallContext; projection: WorkspaceProjection }): void;
    surface(required: { context: CallContext; emission: SurfaceEmission }): Promise<void>;
    handle(required: { request: HttpRequest; context: CallContext }): Promise<HttpResponse>;
    checkAttachment(required: { context: CallContext } & Pick<AssistantRunRequest, 'frontendSessionId' | 'frontendBindToken'>): Outcome<void>;
    bindRun(required: { context: CallContext; runId: string; expiresAt: number; conversationId?: string } & Pick<AssistantRunRequest, 'frontendSessionId' | 'frontendBindToken' | 'watch'>): Outcome<void>;
    watch(required: { context: CallContext; signal?: AbortSignal; message: WatchMessage }): Promise<Outcome<unknown>>;
    actionContext(required: { context: CallContext; runId: string; frontendSessionId: string; watchToken?: string }): Outcome<CallContext>;
    endRun(required: { context: CallContext; runId: string; status: 'completed' | 'cancelled' | 'interrupted'; failure?: ChatFailure }): Promise<void>;
    dispose(required: Record<string, never>): Promise<void>;
}
function sameOwner(required: { left: CallContext; right: CallContext }): boolean {
    return required.left.scope.ownerId === required.right.scope.ownerId && required.left.scope.workspaceId === required.right.scope.workspaceId;
}
function ownsAttachment({ session, context, token }: { session: Session; context: CallContext; token?: string }): boolean {
    return !session.closed && session.token === token && sameOwner({ left: session.context, right: context });
}
function response(required: { result: Outcome<unknown> }): HttpResponse {
    const status = required.result.ok ? 200 : { invalid_input: 400, unauthenticated: 401, forbidden: 403, expired: 409,
        conflict: 409, limit_exceeded: 413, unavailable: 503, not_implemented: 503, cancelled: 409, protocol_mismatch: 502 }[required.result.error.code];
    return { status, body: required.result };
}
function frame(required: { value: unknown }): Uint8Array {
    return new TextEncoder().encode('data: ' + JSON.stringify(required.value) + '\n\n');
}

/** Relay bounded plain JSON to exactly the attached owner session. Pending calls settle on
 * response, deadline, run revocation, disconnect or disposal; there are no retries.
 * @complexity <=32 sessions/bindings, <=64 pending calls, <=32 queued frames/session.
 * Page inputs/results and surface envelopes are capped at 64 KiB; frames add bounded identity.
 */
export function createFrontendSessions(required: {
    observer?: ObserverPort;
    storedCharts?: Pick<AssistantEventReads, 'chartOperations'>;
    surfaceExchanges?: Pick<SurfaceExchangeStore, 'deliver'>;
    clock: ClockPort; ids: IdPort; schedule: Schedule; randomToken(required: Record<string, never>): string;
    authorize(required: { context: CallContext }): Outcome<void>;
    disconnected(required: { context: CallContext; runId: string }): Promise<void>;
}): FrontendSessions {
    const sessions = new Map<string, Session>();
    const bindings = new Map<string, Binding>();
    const pending = new Map<string, Pending>();
    const deliveries = new Map<string, ChartDelivery>();
    let disposed = false;
    // Every change notice has a number, so a page that reconnects can tell whether it missed one.
    // The first attachment's id names this server run: after a restart no earlier number matches.
    let serverRun: string | undefined;
    let changeCount = 0;
    const lastChange = () => `${serverRun}.${changeCount}`;
    let disconnects = Promise.resolve();
    let disconnectFailure: { reason: unknown } | undefined;

    /** EventTarget/timer callbacks must stay synchronous. Local revocation is immediate;
     * queued durable cleanup is serialized, awaited by stream cancellation/endRun/dispose,
     * and its first failure is retained for the lifecycle caller instead of being dropped.
     */
    function disconnect(input: { context: CallContext; runId: string }): void {
        disconnects = disconnects.then(async () => { await required.disconnected(input); })
            .catch(reason => { disconnectFailure ??= { reason }; });
    }
    async function settleDisconnects(): Promise<void> {
        await disconnects;
        if (disconnectFailure) throw disconnectFailure.reason;
    }

    function voidPending(input: { binding: Binding }): void {
        input.binding.session.frames = input.binding.session.frames.filter(frame => frame.runId !== input.binding.context.runId);
        for (const entry of pending.values()) if (entry.binding === input.binding)
            entry.finish(localFailure({ code: 'cancelled', message: 'Frontend invocation voided; browser effects remain unconfirmed' }));
    }
    function removeBinding(input: { runId: string; binding: Binding; status?: 'cancelled' | 'interrupted'; failure?: ChatFailure }): void {
        bindings.delete(input.runId);
        voidPending(input);
        if (!input.binding.completed || input.status) discardDeliveries({ binding: input.binding });
        disconnect({ context: input.binding.context, runId: input.runId });
        const failure = helperFailureForChat(input);
        if (!input.binding.session.closed) enqueue({ session: input.binding.session, value: { type: 'voided', runId: input.runId,
            frontendSessionId: input.binding.session.id, status: input.status ?? 'interrupted',
            // The browser ends its run on this frame, ahead of the polled error event, so it says why.
            ...(failure ? { failure } : {}) } });
    }
    function discardDeliveries({ binding, session }: { binding?: Binding; session?: Session }): void {
        for (const [id, delivery] of deliveries)
            if (delivery.binding === binding || delivery.binding.session === session) deliveries.delete(id);
    }
    function rememberDelivery({ delivery }: { delivery: ChartDelivery }): void {
        deliveries.set(delivery.sent.invocationId, delivery);
        if (deliveries.size > 64) deliveries.delete(deliveries.keys().next().value!);
    }
    function acknowledgeDelivery({ context, result }: { context: CallContext; result: SurfaceAcknowledgement }): Outcome<void> | undefined {
        const delivery = deliveries.get(result.invocationId);
        if (!delivery) return;
        const { binding, sent } = delivery;
        if (!sameOwner({ left: context, right: binding.context }) || context.principal.kind !== 'owner'
            || result.surfaceId !== sent.surfaceId || result.runId !== sent.runId || result.frontendSessionId !== sent.frontendSessionId)
            return localFailure({ code: 'forbidden', message: 'Surface acknowledgement identity mismatch' });
        if (binding.expiresAt <= required.clock.now({})) return localFailure({ code: 'expired', message: 'Frontend run expired' });
        if (delivery.receipt || result.status === 'sent') return { ok: true, value: undefined };
        delivery.receipt = result;
        binding.session.charts.remember({ conversationId: binding.conversationId!, result, messages: delivery.messages });
        return { ok: true, value: undefined };
    }
    function readDelivery({ binding, surfaceId }: { binding: Binding; surfaceId?: string }): Outcome<unknown> | undefined {
        if (!surfaceId) return;
        const delivery = [...deliveries.values()].findLast(item => item.binding.session === binding.session
            && item.binding.conversationId === binding.conversationId && item.sent.surfaceId === surfaceId);
        if (!delivery || delivery.binding.expiresAt <= required.clock.now({})) return;
        if (delivery.receipt?.status === 'failed') return { ok: false, error: delivery.receipt.error };
        return { ok: true, value: delivery.receipt ?? delivery.sent };
    }
    function enqueue(input: { session: Session; value: unknown; runId?: string }): Outcome<void> {
        if (input.session.closed) return localFailure({ message: 'Frontend is disconnected' });
        if (input.session.frames.length >= 32) { input.session.close(); return localFailure({ code: 'limit_exceeded', message: 'Frontend buffer full' }); }
        input.session.frames.push({ bytes: frame(input), runId: input.runId }); input.session.wake?.();
        return { ok: true, value: undefined };
    }
    function liveBinding(input: { context: CallContext }): Outcome<Binding> {
        const binding = bindings.get(input.context.runId ?? '');
        if (!binding || binding.session.closed || !sameOwner({ left: binding.context, right: input.context }))
            return localFailure({ code: 'forbidden', message: 'No frontend is bound to this run' });
        if (binding.expiresAt <= required.clock.now({})) { removeBinding({ runId: input.context.runId!, binding }); return localFailure({ code: 'expired', message: 'Frontend run expired' }); }
        return { ok: true, value: binding };
    }
    function invocation(input: { context: CallContext; surfaceId?: string; chartMessages?: readonly unknown[]; signal?: AbortSignal; value: (required: { invocationId: string; binding: Binding }) => Outcome<unknown> }): Promise<Outcome<unknown>> {
        const authorized = required.authorize(input);
        if (!authorized.ok) return Promise.resolve(authorized);
        const found = liveBinding(input);
        if (!found.ok) return Promise.resolve(found);
        if (disposed || input.signal?.aborted) return Promise.resolve(localFailure({ code: 'cancelled', message: 'Frontend request cancelled' }));
        if (pending.size >= 64) return Promise.resolve(localFailure({ code: 'limit_exceeded', message: 'Too many frontend invocations' }));
        const invocationId = required.ids.next({});
        const value = input.value({ invocationId, binding: found.value });
        if (!value.ok) return Promise.resolve(value);
        return waitForResponse({ ...input, binding: found.value, invocationId, value: value.value });
    }
    function waitForResponse(input: { binding: Binding; invocationId: string; value: unknown; surfaceId?: string; chartMessages?: readonly unknown[]; signal?: AbortSignal }): Promise<Outcome<unknown>> {
        return new Promise(resolve => {
            function finish(result: Outcome<unknown>): void {
                if (!pending.delete(input.invocationId)) return;
                cancelDeadline(); input.signal?.removeEventListener('abort', aborted); resolve(result);
            }
            function aborted(): void { finish(localFailure({ code: 'cancelled', message: 'Frontend request cancelled; browser outcome unconfirmed' })); }
            const cancelDeadline = required.schedule({ delayMs: Math.max(0, Math.min(15000, input.binding.expiresAt - required.clock.now({}))),
                callback: () => finish(deadlineResult(input)) });
            pending.set(input.invocationId, { binding: input.binding, surfaceId: input.surfaceId, finish });
            input.signal?.addEventListener('abort', aborted, { once: true });
            if (input.signal?.aborted) { aborted(); return; }
            const sent = enqueue({ session: input.binding.session, value: input.value, runId: input.binding.context.runId });
            if (!sent.ok) finish(sent);
        });
    }
    function deadlineResult({ binding, invocationId, surfaceId, chartMessages }: {
        binding: Binding; invocationId: string; surfaceId?: string; chartMessages?: readonly unknown[];
    }): Outcome<unknown> {
        if (!surfaceId || !chartMessages || !binding.conversationId || binding.expiresAt <= required.clock.now({}))
            return localFailure({ code: 'expired', message: 'Browser acknowledgement timed out; outcome unconfirmed' });
        const sent = { status: 'sent' as const, surfaceId, invocationId, runId: binding.context.runId!, frontendSessionId: binding.session.id };
        rememberDelivery({ delivery: { binding, sent, messages: chartMessages } });
        return { ok: true, value: sent };
    }
    function ownedPending(input: { context: CallContext; sessionId: string; invocationId: string }): Outcome<Pending> {
        const entry = pending.get(input.invocationId);
        if (!entry || entry.binding.session.id !== input.sessionId || !sameOwner({ left: entry.binding.context, right: input.context }))
            return localFailure({ code: 'forbidden', message: 'Invocation unavailable in this session' });
        const live = liveBinding({ context: entry.binding.context });
        if (!live.ok) return live;
        const authority = required.authorize({ context: entry.binding.context });
        return authority.ok ? { ok: true, value: entry } : authority;
    }
    async function answer(input: { request: HttpRequest; context: CallContext; sessionId: string }): Promise<HttpResponse> {
        const body = input.request.readBody ? await input.request.readBody({}) : { ok: true as const, value: input.request.body };
        const parsed = body.ok ? parseBoundary({ schema: responseSchema, input: body.value }) : body;
        if (!parsed.ok) return response({ result: parsed });
        const entry = ownedPending({ ...input, invocationId: parsed.value.invocationId });
        if (!entry.ok) return response({ result: entry });
        if (entry.value.surfaceId) return response({ result: localFailure({ code: 'invalid_input', message: 'Use the surface acknowledgement route' }) });
        entry.value.finish(parsed.value.ok ? { ok: true, value: parsed.value.output }
            : pageRefusal({ message: parsed.value.message }));
        return response({ result: { ok: true, value: { status: 'recorded' } } });
    }
    function logAttachment({ context, outcome }: { context: CallContext; outcome: 'attached' | 'bound' | 'detached' | 'stale' }): void {
        try { required.observer?.observe({ operation: 'server.frontend.attachment', outcome, correlationId: context.correlationId, traceId: context.traceId, runId: context.runId }); }
        catch { /* Diagnostics do not change attachment ownership. */ }
    }

    function checkAttachment(input: Parameters<FrontendSessions['checkAttachment']>[0], options?: { beforeAcceptance: true }): Outcome<Session | undefined> {
        if (!input.frontendSessionId && !input.frontendBindToken) return { ok: true, value: undefined };
        const session = sessions.get(input.frontendSessionId ?? '');
        if (session && ownsAttachment({ session, context: input.context, token: input.frontendBindToken }))
            return { ok: true, value: session };
        logAttachment({ ...input, outcome: 'stale' });
        if (!session && options?.beforeAcceptance) return { ok: false, error: { code: 'conflict', reason: 'frontend_attachment_stale',
            message: 'Studio disconnected before your message was accepted.', retryable: true } };
        return localFailure({ code: 'forbidden', message: 'The Studio attachment is no longer available.' });
    }

    function attach(input: { request: HttpRequest; context: CallContext }): HttpResponse {
        const query = z.strictObject({ capabilities: z.string().max(2048) }).safeParse(input.request.query);
        if (!query.success) return response({ result: localFailure({ code: 'invalid_input', message: 'Invalid frontend capabilities' }) });
        const capabilities = query.data.capabilities.split(',');
        if (capabilities.some(id => id !== watchCapability && !studioPageToolIds.includes(id)))
            return response({ result: localFailure({ code: 'invalid_input', message: 'Unknown page capability' }) });
        if (disposed || sessions.size >= 32) return response({ result: localFailure({ code: 'limit_exceeded', message: 'Frontend session limit reached' }) });
        const session: Session = { charts: createLiveChartSurfaces(), id: required.ids.next({}), token: required.randomToken({}), context: input.context,
            capabilities: new Set(capabilities), frames: [], closed: false, close() {
                if (session.closed) return;
                session.closed = true; sessions.delete(session.id); discardDeliveries({ session });
                logAttachment({ context: session.context, outcome: 'detached' });
                for (const [runId, binding] of bindings) if (binding.session === session) removeBinding({ runId, binding });
                session.frames.length = 0; session.wake?.(); cleanup();
            } };
        const cleanup = streamLifetime({ session, signal: input.request.signal, schedule: required.schedule, live: () => [...bindings.values()].some(binding => binding.session === session && !binding.completed && binding.expiresAt > required.clock.now({})) });
        sessions.set(session.id, session);
        logAttachment({ ...input, outcome: 'attached' });
        serverRun ??= session.id;
        enqueue({ session, value: { type: 'attached', sessionId: session.id, bindToken: session.token, changes: lastChange() } });
        if (input.request.signal?.aborted) session.close();
        return { status: 200, body: undefined, contentType: 'text/event-stream; charset=utf-8',
            headers: { 'x-accel-buffering': 'no' }, stream: { chunks: sessionFrames({ session, settleDisconnects }), async cancel() { session.close(); await settleDisconnects(); } } };
    }
    async function relaySurface(input: Parameters<UiFrontendPort['render']>[0] & { chartMessages?: readonly unknown[] }): ReturnType<UiFrontendPort['render']> {
        const result = await invocation({ ...input, value: ({ invocationId, binding }) => parseBoundary({ schema: a2uiSurfacePayloadSchema,
            input: { type: 'a2ui', version: 'v1.0', surfaceId: input.surfaceId, invocationId, runId: binding.context.runId,
                frontendSessionId: binding.session.id, messages: input.messages } }) });
        return result.ok ? parseBoundary({ schema: surfaceAcknowledgementSchema, input: result.value }) : result;
    }

    async function restoreCharts({ session, context, conversationId }: Binding): Promise<void> {
        if (!required.storedCharts || !conversationId) return;
        const operations = await required.storedCharts.chartOperations({ ...context.scope, conversationId });
        session.charts.restore({ conversationId, operations });
    }

    const frontend: UiFrontendPort = {
        page(input) { return invocation({ ...input, value: ({ invocationId, binding }) => {
            if (!binding.session.capabilities.has(input.name)) return localFailure({ code: 'unavailable', message: 'Frontend does not serve this page capability' });
            const parsed = boundedJsonSchema.safeParse(input.input);
            return parsed.success ? { ok: true, value: { type: 'invocation', invocationId, capabilityId: input.name,
                input: parsed.data, runId: binding.context.runId, frontendSessionId: binding.session.id } }
                : localFailure({ code: 'invalid_input', message: 'Invalid page input' });
        } }); },
        async render(input) {
            const binding = liveBinding(input);
            if (binding.ok && surfaceHasChart({ messages: input.messages }))
                await restoreCharts(binding.value);
            const result = await relaySurface({ ...input, chartMessages: surfaceHasChart({ messages: input.messages }) ? input.messages : undefined });
            if (binding.ok && binding.value.conversationId && result.ok)
                binding.value.session.charts.remember({ conversationId: binding.value.conversationId, result: result.value, messages: input.messages });
            return result;
        },
        async chartSurface(input) {
            const authorized = required.authorize(input);
            if (!authorized.ok) return authorized;
            const binding = liveBinding(input);
            if (!binding.ok) return binding;
            const { session, conversationId } = binding.value;
            if (!conversationId) return localFailure({ code: 'unavailable', message: 'No live conversation is bound to this run' });
            await restoreCharts(binding.value);
            if (input.input.action === 'read') {
                const readback = session.charts.read({ conversationId, surfaceId: input.input.surfaceId });
                return readback.ok ? readback : readDelivery({ binding: binding.value, surfaceId: input.input.surfaceId }) ?? readback;
            }
            return session.charts.applyEdit({ conversationId, edit: input.input, replace: replacement => {
                const messages = prepareUiSurface({ ...required, input: { components: replacement.components }, surfaceId: replacement.surfaceId });
                if (!messages.ok) return Promise.resolve(messages);
                return relaySurface({ ...input, surfaceId: replacement.surfaceId, messages: messages.value });
            } });
        },
        async acknowledge(input) {
            const parsed = parseBoundary({ schema: surfaceAcknowledgementSchema, input: input.result });
            if (!parsed.ok) return parsed;
            const result = parsed.value;
            const late = acknowledgeDelivery({ context: input.context, result });
            if (late) return late;
            const entry = ownedPending({ context: input.context, sessionId: result.frontendSessionId, invocationId: result.invocationId });
            if (!entry.ok) return entry;
            if (entry.value.surfaceId !== result.surfaceId || entry.value.binding.context.runId !== result.runId)
                return localFailure({ code: 'forbidden', message: 'Surface acknowledgement identity mismatch' });
            if (result.status !== 'sent') entry.value.finish({ ok: true, value: result });
            return { ok: true, value: undefined };
        },
    };
    function notify({ context, message }: { context: CallContext; message: { type: 'addons-changed' } | { type: 'projection-changed'; projection: WorkspaceProjection } }): void {
        changeCount++;
        for (const session of sessions.values()) {
            if (sameOwner({ left: session.context, right: context }))
                enqueue({ session, value: { ...message, frontendSessionId: session.id, changes: lastChange() } });
        }
    }
    return { frontend,
        async connectorSignIn({ context, authUrl }) {
            const binding = context.runId ? bindings.get(context.runId) : undefined;
            if (!binding || !sameOwner({ left: binding.context, right: context })) throw new Error('No owner frontend is bound to connector sign-in.');
            const url = new URL(authUrl);
            const href = url.pathname + url.search;
            if (!/^\/api\/connectors\/oauth\/start\/[A-Za-z0-9_-]+\?signin=1$/.test(href)) throw new Error('Invalid hosted connector sign-in link.');
            enqueue({ session: binding.session, value: { type: 'connector-sign-in', frontendSessionId: binding.session.id, href } });
        },
        addonsChanged: input => notify({ ...input, message: { type: 'addons-changed' } }),
        projectionChanged: input => notify({ context: input.context, message: { type: 'projection-changed', projection: input.projection } }),
        async watch(input) {
            const binding = bindings.get(input.message.runId);
            if (!binding?.watch || !binding.session.capabilities.has(watchCapability)) return { ok: true, value: 'background' };
            return invocation({ ...input, value: ({ invocationId, binding }) => {
                const parsed = watchMessageSchema.safeParse(input.message);
                return parsed.success ? { ok: true, value: { type: 'invocation', invocationId, capabilityId: watchCapability,
                    input: parsed.data, runId: binding.context.runId, frontendSessionId: binding.session.id } }
                    : localFailure({ code: 'invalid_input', message: 'Invalid watch message' });
            } });
        },
        async surface(input) {
            const authorized = required.authorize(input);
            const binding = liveBinding(input);
            if (!authorized.ok || !binding.ok || input.emission.channel !== 'mcp-ui') throw new Error('Interactive frontend unavailable');
            const parsed = mcpUiSurfaceFrameSchema.safeParse({ type: 'mcp-ui', runId: input.context.runId,
                frontendSessionId: binding.value.session.id, resource: input.emission.payload.resource });
            if (!parsed.success || !enqueue({ session: binding.value.session, value: parsed.data, runId: input.context.runId }).ok)
                throw new Error('Interactive surface refused');
        },
        async handle(input) {
            if (input.context.principal.kind !== 'owner') return { status: 403, body: localFailure({ code: 'forbidden', message: 'Owner frontend authentication required' }) };
            if (matchesRoute({ request: input.request, route: frontendRouteKeys[0] })) return deliverSurfaceAnswer({ ...input, store: required.surfaceExchanges });
            if (matchesRoute({ request: input.request, route: frontendRouteKeys[1] })) return attach(input);
            const match = /^\/api\/frontend-sessions\/([^/]+)\/responses$/.exec(input.request.path);
            if (!match || !matchesRoute({ request: input.request, route: frontendRouteKeys[2] }, { path: match[0] })) return { status: 404, body: localFailure({ code: 'invalid_input', message: 'Frontend route unavailable' }) };
            const session = idSchema.safeParse(match[1]);
            return session.success ? answer({ ...input, sessionId: session.data }) : response({ result: localFailure({ code: 'invalid_input', message: 'Invalid frontend session' }) });
        },
        checkAttachment(input) {
            const attachment = checkAttachment(input, { beforeAcceptance: true });
            return attachment.ok ? { ok: true, value: undefined } : attachment;
        },
        bindRun(input) {
            const attachment = checkAttachment(input);
            if (!attachment.ok) return attachment;
            const session = attachment.value;
            if (!session) return { ok: true, value: undefined };
            for (const [runId, binding] of bindings) if (binding.completed || binding.expiresAt <= required.clock.now({})) removeBinding({ runId, binding });
            if (bindings.size >= 32) return localFailure({ code: 'limit_exceeded', message: 'Frontend run binding limit reached' });
            bindings.set(input.runId, { session, conversationId: input.conversationId, context: { ...input.context, runId: input.runId }, expiresAt: input.expiresAt, completed: false, watch: input.watch === true });
            const sent = enqueue({ session, runId: input.runId, value: { type: 'bound', runId: input.runId, frontendSessionId: session.id, expiresAt: input.expiresAt } });
            if (!sent.ok) return sent;
            logAttachment({ ...input, outcome: 'bound' });
            return { ok: true, value: undefined };
        },
        actionContext(input) {
            const binding = liveBinding({ context: { ...input.context, runId: input.runId } });
            if (!binding.ok) return binding;
            if (input.context.principal.kind !== 'owner' || binding.value.session.id !== input.frontendSessionId)
                return localFailure({ code: 'forbidden', message: 'Surface action belongs to another frontend' });
            if (input.watchToken !== undefined && (!binding.value.watch || binding.value.completed || binding.value.session.token !== input.watchToken))
                return localFailure({ code: 'forbidden', message: 'Watch continuation belongs to another attachment' });
            return { ok: true, value: { ...input.context, runId: input.runId } };
        },
        async endRun(input) {
            const binding = bindings.get(input.runId);
            if (!binding || !sameOwner({ left: binding.context, right: input.context })) { await settleDisconnects(); return; }
            if (input.status === 'completed') { binding.completed = true; voidPending({ binding }); await settleDisconnects(); return; }
            removeBinding({ ...input, binding, status: input.status === 'cancelled' ? 'cancelled' : 'interrupted' });
            await settleDisconnects();
        },
        async dispose() { disposed = true; for (const session of sessions.values()) session.close(); await settleDisconnects(); },
    };
}

/** One pending pull per stream. Disconnect/deadline wakes the iterator and clears all timers. */
async function* sessionFrames(required: { session: Session; settleDisconnects(): Promise<void> }): AsyncIterable<Uint8Array> {
    const session = required.session;
    try {
        while (!session.closed) {
            const next = session.frames.shift();
            if (next) yield next.bytes;
            else await new Promise<void>(resolve => { session.wake = resolve; if (session.closed || session.frames.length) resolve(); });
            session.wake = undefined;
        }
    } finally { session.close(); await required.settleDisconnects(); }
}
/** Keep EventSource alive for five minutes; reattachment gets a new token and voids old runs. */
function streamLifetime(required: { session: Session; signal?: AbortSignal; schedule: Schedule; live(): boolean }): () => void {
    const close = () => required.session.close();
    const heartbeat = () => {
        if (required.session.closed) return;
        if (required.session.frames.length < 32) { required.session.frames.push({ bytes: new TextEncoder().encode(': keepalive\n\n') }); required.session.wake?.(); }
        cancelHeartbeat = required.schedule({ delayMs: 10000, callback: heartbeat });
    };
    let cancelHeartbeat = required.schedule({ delayMs: 10000, callback: heartbeat });
    const lifetime = (): void => {
        if (required.live()) { cancelLifetime = required.schedule({ delayMs: 10000, callback: lifetime }); return; }
        close();
    };
    let cancelLifetime = required.schedule({ delayMs: 300000, callback: lifetime });
    required.signal?.addEventListener('abort', close, { once: true });
    return () => { cancelHeartbeat(); cancelLifetime(); required.signal?.removeEventListener('abort', close); };
}

// JINI gap: deliverSurfaceCallback also restores closed cards, so it asks for a stream scheduler and a signal; this route only delivers.
/** Terminal card answer delivery.
 * The answer route only delivers. It requires a non-empty string `params.__exchangeId`.
 * It refuses any body without one and any body containing `__typedAnswer`, with or without an id.
 * It never calls `findTypedAnswerTarget` and never executes a tool.
 * It calls `deliver({exchangeId, params, principalId: scope.ownerId}, {toolId: toolName, channel: 'mcp-ui'})`.
 * Set the card's `ctx.principal.id` to `scope.ownerId`, not the agent id, or real answers fail as binding-mismatch.
 */
async function deliverSurfaceAnswer(required: { request: HttpRequest; context: CallContext; store?: Pick<SurfaceExchangeStore, 'deliver'> }): Promise<HttpResponse> {
    const body = required.request.readBody ? await required.request.readBody({}) : { ok: true as const, value: required.request.body };
    const schema = z.strictObject({ toolName: idSchema, params: z.record(z.string(), boundedJsonSchema) });
    const parsed = body.ok ? schema.safeParse(body.value) : undefined;
    if (!parsed?.success || typeof parsed.data.params.__exchangeId !== 'string' || !parsed.data.params.__exchangeId.trim()
        || Object.hasOwn(parsed.data.params, '__typedAnswer'))
        return { status: 400, body: { error: 'An explicit exchange answer is required' } };
    if (!required.store) return { status: 503, body: { error: 'Interactive cards unavailable' } };
    const { toolName, params } = parsed.data;
    const delivered = required.store.deliver({ exchangeId: params.__exchangeId as string, params, principalId: required.context.scope.ownerId }, { toolId: toolName, channel: 'mcp-ui' });
    return delivered.ok ? { status: 202, body: { delivered: true } }
        : { status: 403, body: { error: 'Card is unavailable for this owner and tool' } };
}

const frontendPaths = { calls: '/api/frontend-sessions/mcp-ui/tool-calls', stream: '/api/frontend-sessions/stream' } as const;
export const frontendRouteKeys = ['POST ' + frontendPaths.calls, 'GET ' + frontendPaths.stream, 'POST /api/frontend-sessions/:id/responses'] as const;
