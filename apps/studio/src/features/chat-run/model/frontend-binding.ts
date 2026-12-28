import { z } from 'zod';
import { mcpUiSurfaceFrameSchema, watchCapability, studioPageToolIds, themePackCapability, a2uiSurfacePayloadSchema, boundedJsonSchema, idSchema, chatFailureSchema, type ChatFailure } from '@open-marketing/contracts';
import { executePageCapability, pageCapabilitiesForDriver, type NavigationTools, type PageDriver } from '@jini-ai/agentic';
import { createFrontendSessionBridge, type FrontendSessionBridge, type FrontendSessionBridgeArgs } from '@jini-ai/chat/react';
import { retryWhileUnreachable } from '@jini-ai/ui/panel-kit';
import type { StudioRuntime } from '../../../shared/api/index.js';
import { projectionSchema, type WorkspaceProjection } from '../../../shared/api/projections.js';
import type { StudioPageDriver } from './page-actions.js';
import { allowanceOwnerHandoffHandle } from '../../../shared/ui/allowance-owner-handoff.js';

const pageFillSchema = z.object({ handle: z.string(), text: z.string() });
const unsettledSelection = z.object({ selection: z.literal('unconfirmed') }).passthrough();
const itemDestination = z.object({ page: z.string(), item: z.string().optional(), entity: z.object({ id: z.string() }).optional() });
const openRecord = z.object({ route: z.string(), selection: z.object({ id: z.string(), kind: z.string() }).nullable() });

/** Jini observes once after navigation. A lazy Studio panel may still be mounting. */
async function settleNavigation(required: { input: unknown; result: unknown; navigation?: NavigationTools; wait: Pick<StudioRuntime, 'timers'>['timers']['wait'] }, options?: { signal?: AbortSignal }) {
    const { navigation } = required;
    const result = unsettledSelection.safeParse(required.result);
    const target = itemDestination.safeParse(required.input).data;
    const id = target?.item ?? target?.entity?.id;
    if (!navigation || !result.success || !target || !id) return required.result;
    for (let retry = 0; retry < 10; retry++) {
        options?.signal?.throwIfAborted();
        const context = openRecord.safeParse(await navigation.execute({ capabilityId: 'page.context', input: {} }, options)).data;
        if (context?.route === target.page && context.selection?.id === id
            && (target.page !== 'media-library' || context.selection.kind === 'lightbox')) return { ...result.data, selection: 'confirmed' };
        await required.wait({ delayMs: 100, signal: options?.signal });
    }
    return { nextAction: { tool: 'page.context', input: {}, instruction: 'Check the visible selection. If the requested item is not open, offer to open it from the visible list.' }, ...result.data };
}

/** Jini retains executed invocation IDs and closes the frontend attachment on disposal.
 * Transport must bind authenticated session/run identity before releasing invocation frames.
 * Read the current session ID at run-start; reconnects replace it. No local executor is added.
 */
export function bindPageActions(required: {
    runtime: Pick<StudioRuntime, 'abort' | 'timers'>;
    driver: StudioPageDriver; transport: FrontendSessionBridgeArgs; navigation?: NavigationTools;
    currentRun(): { runId: string; expiresAt: number; frontendSessionId?: string } | null;
    onBound(required: { runId: string; expiresAt: number; frontendSessionId: string }): void;
    onVoided(required: { runId: string; status: 'cancelled' | 'interrupted'; failure?: ChatFailure }): void;
    onSurface(required: { input: unknown }): void;
    onAddonsChanged?(): void;
    onConnectorSignIn?(input: { href: string }): void;
    onProjectionChanged?(required: { projection: WorkspaceProjection }): void;
    onError(required: { error: unknown }): void;
    /** `missed` is false only when this page already received every change the server announced. */
    onConnection?(required: { online: boolean; missed?: boolean }): void;
    watch?(required: { input: unknown }): Promise<unknown>;
}): FrontendSessionBridge & { sessionId(): string | undefined } {
    let sessionId: string | undefined;
    let currentSource: ReturnType<FrontendSessionBridgeArgs['openStream']> | undefined;
    const changes = createChangeLog();
    const recovery = required.runtime.abort();
    let reconnecting: Promise<unknown> | undefined;
    // Jini 0.7.4 uses discovery in page.click solely to reveal the exact clicked handle.
    // Retire this adapter when Jini can reveal a clicked handle without discovery.
    const clickDriver: PageDriver = { ...required.driver, findElements(_input, filter) {
        return filter?.query ? required.driver.findExactElement({ handle: filter.query }) : Promise.resolve([]);
    } };
    const capabilityIds = [...pageCapabilitiesForDriver({ driver: required.driver }).map(({ id }) => id),
        ...(required.navigation?.capabilityIds ?? [])].filter(id => studioPageToolIds.includes(id));
    if (required.driver.themePackAction) capabilityIds.push(themePackCapability);
    const transport = { ...required.transport, openStream: (input: { url: string }) => {
        // Jini uses repeated capability fields; OM's HTTP boundary accepts unique fields only.
        const url = new URL(input.url, 'http://om.invalid');
        const capabilities = url.searchParams.getAll('capability').filter(id => id === watchCapability || capabilityIds.includes(id));
        url.searchParams.delete('capability'); url.searchParams.set('capabilities', capabilities.join(','));
        const source = required.transport.openStream({ url: url.pathname + url.search });
        currentSource = source;
        source.addEventListener('message', event => {
            if (currentSource !== source) return;
            try {
                const frame: unknown = JSON.parse(event.data);
                const accepted = checkedFrontendFrame({ input: frame, sessionId, run: required.currentRun() });
                if (!accepted.ok) { event.stopImmediatePropagation(); required.onError({ error: new Error(accepted.reason) }); return; }
                if (accepted.type === 'attached') {
                    sessionId = accepted.sessionId;
                    required.onConnection?.({ online: true, missed: changes.attached(accepted) });
                }
                if (accepted.type === 'bound') required.onBound(accepted.binding);
                if (accepted.type === 'voided') required.onVoided(accepted.binding);
                if (handleFrontendNotification({ accepted, required, event, changes })) return;
                if (accepted.type === 'surface') required.onSurface({ input: frame });
                if (mcpUiSurfaceFrameSchema.safeParse(frame).success) event.stopImmediatePropagation();
            } catch { event.stopImmediatePropagation(); required.onError({ error: new Error('Invalid frontend frame') }); }
        });
        source.addEventListener('error', () => {
            if (currentSource !== source) return;
            sessionId = undefined;
            required.onConnection?.({ online: false });
        });
        return source;
    } };
    const bridge = createFrontendSessionBridge(transport, {
        executors: required.watch ? { [watchCapability]: (_id, input) => required.watch!({ input }) } : undefined,
        page: {
            capabilityIds,
            async execute(input, options) {
                if (!capabilityIds.includes(input.capabilityId)) throw new Error('Unsupported frontend capability');
                if (input.capabilityId === themePackCapability) return required.driver.themePackAction?.({ input: input.input }, options);
                const fill = input.capabilityId === 'page.fill' ? pageFillSchema.safeParse(input.input).data : undefined;
                if (fill?.handle === allowanceOwnerHandoffHandle) {
                    if (!required.driver.stageAllowance) throw new Error('Allowance handoff unavailable');
                    return required.driver.stageAllowance(fill, options);
                }
                const result = await (required.navigation?.capabilityIds.includes(input.capabilityId)
                    ? required.navigation.execute(input, options)
                    : executePageCapability({ ...input, driver: input.capabilityId === 'page.click' ? clickDriver : required.driver }, options));
                return input.capabilityId === 'page.navigate' || input.capabilityId === 'navigation.open'
                    ? settleNavigation({ input: input.input, result, navigation: required.navigation,
                        wait: args => required.runtime.timers.wait(args) }, options) : result;
            },
        },
        onError: error => { required.onError({ error }); recover({}); },
    });
    function recover(_input: Record<string, never>): void {
        if (recovery.signal.aborted || reconnecting) return;
        // One bounded Jini retry schedule per outage; repeated errors share the same recovery.
        reconnecting = retryWhileUnreachable({ load: () => bridge.rebind({ signal: recovery.signal }), signal: recovery.signal,
            isUnreachable: () => !recovery.signal.aborted }, {
            wait: ({ ms, signal }) => required.runtime.timers.wait({ delayMs: ms, signal }),
        }).then(() => {
            reconnecting = undefined;
            // A stream can attach and drop before the successful rebind settles. Its error shared
            // this recovery, so start a new one if that attachment is already gone.
            if (!sessionId) recover({});
        }, error => {
            reconnecting = undefined;
            if (!recovery.signal.aborted) required.onError({ error });
        });
    }
    void bridge.ready.catch(error => required.onError({ error }));
    return { ...bridge, sessionId: () => bridge.bindToken() ? sessionId : undefined,
        close() { recovery.abort(); currentSource = undefined; sessionId = undefined; bridge.close(); } };
}

/** Parse frames before Jini executes them. Reconnect and foreign run/session frames cannot drive UI.
 * @complexity O(frame bytes), bounded to 64 KiB JSON; no browser effects.
 */
export function checkedFrontendFrame(required: { input: unknown; sessionId?: string; run: { runId: string; frontendSessionId?: string } | null }): FrontendFrame {
    const control = frontendControlSchema.safeParse(required.input);
    if (control.success) return checkedFrontendControl({ control: control.data, sessionId: required.sessionId });
    const surface = z.union([a2uiSurfacePayloadSchema, mcpUiSurfaceFrameSchema]).safeParse(required.input);
    const invocation = z.strictObject({ type: z.literal('invocation'), invocationId: idSchema, capabilityId: idSchema, runId: idSchema, frontendSessionId: idSchema, input: boundedJsonSchema }).safeParse(required.input);
    const parsed = surface.success ? surface.data : invocation.success ? invocation.data : null;
    if (!matchesFrontendRun({ frame: parsed, sessionId: required.sessionId, run: required.run }))
        return { ok: false, reason: 'Frontend frame belongs to another run/session' };
    if (invocation.success && invocation.data.capabilityId !== watchCapability && !studioPageToolIds.includes(invocation.data.capabilityId))
        return { ok: false, reason: 'Unsupported frontend capability' };
    return { ok: true, type: surface.success ? 'surface' : 'invocation' };
}
type FrontendFrame = { ok: true; type: 'attached'; sessionId: string; changes?: string | undefined }
    | { ok: true; type: 'bound'; binding: { runId: string; expiresAt: number; frontendSessionId: string } }
    | { ok: true; type: 'voided'; binding: { runId: string; status: 'cancelled' | 'interrupted'; failure?: ChatFailure } }
    | { ok: true; type: 'connector-sign-in'; href: string }
    | { ok: true; type: 'projection-changed'; projection: WorkspaceProjection; changes?: string | undefined }
    | { ok: true; type: 'addons-changed'; changes?: string | undefined }
    | { ok: true; type: 'surface' | 'invocation' } | { ok: false; reason: string };
/** The server numbers its change notices. Equal numbers after a reconnect mean nothing was missed. */
function createChangeLog() {
    let seen: string | undefined;
    return {
        noted(input: { changes?: string | undefined }): void { seen = input.changes; },
        attached(input: { changes?: string | undefined }): boolean {
            const missed = seen === undefined || seen !== input.changes;
            seen = input.changes;
            return missed;
        },
    };
}
function handleFrontendNotification({ accepted, required, event, changes }: {
    accepted: Extract<FrontendFrame, { ok: true }>; required: Parameters<typeof bindPageActions>[0];
    event: Pick<Event, 'stopImmediatePropagation'>; changes: ReturnType<typeof createChangeLog>;
}): boolean {
    switch (accepted.type) {
        case 'addons-changed': event.stopImmediatePropagation(); changes.noted(accepted); required.onAddonsChanged?.(); return true;
        case 'connector-sign-in': event.stopImmediatePropagation(); required.onConnectorSignIn?.(accepted); return true;
        case 'projection-changed': event.stopImmediatePropagation(); changes.noted(accepted); required.onProjectionChanged?.(accepted); return true;
        default: return false;
    }
}

const lastChangeSchema = z.string().min(1).max(200).optional();
const frontendControlSchema = z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('attached'), sessionId: idSchema, bindToken: z.string().min(1).max(8192), changes: lastChangeSchema }),
    z.strictObject({ type: z.literal('connector-sign-in'), frontendSessionId: idSchema,
        href: z.string().regex(/^\/api\/connectors\/oauth\/start\/[A-Za-z0-9_-]{1,100}\?signin=1$/) }),
    z.strictObject({ type: z.literal('addons-changed'), frontendSessionId: idSchema, changes: lastChangeSchema }),
    z.strictObject({ type: z.literal('projection-changed'), frontendSessionId: idSchema, projection: projectionSchema, changes: lastChangeSchema }),
    z.strictObject({ type: z.literal('bound'), runId: idSchema, expiresAt: z.number().int().nonnegative(), frontendSessionId: idSchema }),
    z.strictObject({ type: z.literal('voided'), runId: idSchema, frontendSessionId: idSchema, status: z.enum(['cancelled', 'interrupted']), failure: chatFailureSchema.optional() }),
]);
/** Control frames must refer to this attachment; the session owns the run-start/terminal state. */
function checkedFrontendControl(required: { control: z.infer<typeof frontendControlSchema>; sessionId?: string }): FrontendFrame {
    const control = required.control;
    if (control.type === 'attached') return { ok: true, type: 'attached', sessionId: control.sessionId, changes: control.changes };
    if (control.frontendSessionId !== required.sessionId) return { ok: false, reason: 'Frontend control belongs to another attachment' };
    if (control.type === 'addons-changed') return { ok: true, type: 'addons-changed', changes: control.changes };
    if (control.type === 'connector-sign-in') return { ok: true, type: control.type, href: control.href };
    if (control.type === 'projection-changed') return { ok: true, type: 'projection-changed', projection: control.projection, changes: control.changes };
    return control.type === 'bound' ? { ok: true, type: 'bound', binding: control } : { ok: true, type: 'voided', binding: control };
}
/** Invocation/surface identity is independent of Jini's component or page argument schemas. */
function matchesFrontendRun(required: { frame: { runId: string; frontendSessionId: string } | null; sessionId?: string; run: { runId: string; frontendSessionId?: string } | null }): boolean {
    return required.frame !== null && required.run !== null && required.frame.runId === required.run.runId
        && required.frame.frontendSessionId === required.sessionId && required.frame.frontendSessionId === required.run.frontendSessionId;
}
