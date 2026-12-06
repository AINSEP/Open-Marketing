/** Browser binding only: Jini owns execution, frontend attachment and invocation deduplication. */
import { z } from 'zod';
import { mcpUiSurfaceFrameSchema, watchCapability, a2uiSurfacePayloadSchema, boundedJsonSchema, idSchema, chatDisplayActionHandle, chatDisplaySchema, chatWatchPreferenceHandle, watchPreferenceSchema } from '@open-marketing/contracts';
import { createDomPageDriver } from '@jini-ai/agentic/dom';
import type { DomPageDriverRequired } from '@jini-ai/agentic/dom';
import { executePageCapability, PAGE_CAPABILITIES } from '@jini-ai/agentic';
import { isValidElementHandle, resolveHandleSelector } from '@jini-ai/core/agent-handles';
import type { PageDriver } from '@jini-ai/agentic';
import { createPageEffects } from './page-effects.js';
import type { PageEffectsRequired } from './page-effects.js';
import { createFrontendSessionBridge } from '@jini-ai/chat/react';
import type { FrontendSessionBridge, FrontendSessionBridgeArgs } from '@jini-ai/chat/react';
import type { StudioRuntime } from '../../../shared/api/index.js';
import { retryWhileUnreachable } from '@jini-ai/ui/panel-kit';
import type { ChatDisplay } from '../../../shared/ui/chat-display.js';
import { frontmostModal, renderedOnPage } from '../../../shared/ui/page-visibility.js';
import { chatControl, chatControlField, chatControlState, fillChatControl, isChatControl } from './chat-page-controls.js';

type WatchPreference = z.infer<typeof watchPreferenceSchema>;

type StudioPageDriver = PageDriver & {
    findExactElement(input: { handle: string }): ReturnType<PageDriver['findElements']>;
};

function mediaClick({ element, handle }: { element: Element; handle: string }): boolean {
    if (!element.matches('button[type="button"]') || !element.closest('[data-agent-page="media-library"]')) return false;
    const modal = frontmostModal({ doc: element.ownerDocument });
    if (modal && !modal.contains(element)) return false;
    const part = element.getAttribute('data-jini-part');
    if (part === 'media.preview') return !!element.closest('[data-jini-part="media.card"][data-media-id]');
    if (!element.closest('[data-jini-part="media.lightbox"]')) return false;
    return part === 'media.lightbox.previous' && handle === 'media-lightbox-prev'
        || part === 'media.lightbox.next' && handle === 'media-lightbox-next';
}

/** Only host-declared local controls may write through DOM. Business operations use the OM
 * catalog. Canvas approval articles are readable, and their controls remain human-only.
 * @example createStudioPageDriver({ dom, browser, runtime, currentRun, localWriteHandles });
 * @complexity One live DOM lookup per returned control; handles are resolved, never caller selectors.
 */
export function createStudioPageDriver(required: {
    dom: DomPageDriverRequired; browser: PageEffectsRequired; runtime: StudioRuntime;
    currentRun(): { runId: string; expiresAt: number; frontendSessionId?: string } | null;
    localWriteHandles: ReadonlySet<string>;
    chatDisplay?: ChatDisplay;
    watchMode?(): {
        getSnapshot(): { preference: WatchPreference };
        preference(input: { value: WatchPreference }): void;
    } | undefined;
}): { driver: StudioPageDriver; fill: PageDriver['fill']; clearHighlight(): void; dispose(): void } {
    const driver = createDomPageDriver(required.dom);
    const actions = createPageEffects(required.browser);
    let disposed = false;
    const editedByRun = new WeakMap<HTMLElement, { runId: string; frontendSessionId?: string; text: string }>();
    function visible(input: { handle: string }, options?: { write?: true }): Element | undefined {
        // Chat controls in a portal still use the exact, run-bound chat path.
        if (isChatControl(input)) return;
        const elements = required.dom.root.querySelectorAll(resolveHandleSelector(input));
        const element = elements[0];
        if (elements.length !== 1 || !element.isConnected || element.closest('[data-agent-private], #om-chat, [data-a2ui-surface-id]')) return;
        if (element.parentElement?.closest('.approval-card')) return;
        if (!element.matches('.approval-card') || (!options?.write && element.matches('article'))) return element;
    }
    function admitted(input: { handle?: string; bound?: true }) {
        const run = required.currentRun();
        if (disposed || !run || run.expiresAt <= required.runtime.clock.now({}) || (input.bound && !run.frontendSessionId))
            throw new Error('No live run is bound to this page');
        if (input.handle && !visible({ handle: input.handle }))
            throw new Error('Control is unavailable to the page driver');
        return run;
    }
    function write(input: { handle: string; click?: true }): void {
        admitted({});
        const element = visible(input, { write: true });
        if (!element) throw new Error('Control is unavailable to the page driver');
        if (!required.localWriteHandles.has(input.handle) && !(input.click && mediaClick({ ...input, element })))
            throw new Error('Use the OM catalog for this business action');
    }
    // These settings have no DOM fill targets. Jini observes their values through the existing page.fill binding.
    const displayField = { type: 'text', id: chatDisplayActionHandle };
    const watchField = { type: 'text', id: chatWatchPreferenceHandle };
    function admitChatSetting(input: { handle: string; unavailable: string; bound?: true }): void {
        admitted({ bound: input.bound });
        const { root } = required.dom;
        const dock = root.querySelector('#om-chat');
        if (!dock || !renderedOnPage({ element: dock }) || frontmostModal({ doc: dock.ownerDocument })
            || root.querySelector(resolveHandleSelector(input))) throw new Error(input.unavailable);
    }
    function displayStore(): ChatDisplay {
        admitChatSetting({ handle: chatDisplayActionHandle, unavailable: 'Chat display is unavailable' });
        if (!required.chatDisplay) throw new Error('Chat display is unavailable');
        return required.chatDisplay;
    }
    function watchMode() {
        admitChatSetting({ handle: chatWatchPreferenceHandle, unavailable: 'Assistant work mode is unavailable', bound: true });
        const watch = required.watchMode?.();
        if (!watch) throw new Error('Assistant work mode is unavailable');
        return watch;
    }
    function chatTarget(input: { handle: string }) {
        return chatControl({ ...input, root: required.dom.root });
    }
    function requireChatTarget(input: { handle: string }) {
        const run = admitted({ bound: true });
        const target = chatTarget(input);
        if (!target || target.matches(':disabled, [aria-disabled="true"]')) throw new Error('Chat control is unavailable');
        return { run, target };
    }
    function editedValue({ target, run }: { target: HTMLElement; run: NonNullable<ReturnType<typeof required.currentRun>> }): string | undefined {
        const owned = editedByRun.get(target);
        if (!owned || owned.runId !== run.runId || owned.frontendSessionId !== run.frontendSessionId) return;
        if ((target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) && target.value === owned.text) return owned.text;
    }
    function clickChat(input: { handle: string }) {
        const { run, target } = requireChatTarget(input);
        if (input.handle === 'chat-composer-send') {
            const draft = chatTarget({ handle: 'chat-composer-draft' });
            if (!draft || !editedValue({ target: draft, run })
                || draft.closest('#om-chat')?.querySelector('[data-testid="composer-attachment-tray"] [data-attachment-kind]'))
                throw new Error('The current draft or its attachments require human activation');
        }
        if (input.handle === 'chat-title-commit' || input.handle.startsWith('chat-history-rename-commit-')) {
            if (!(target instanceof HTMLInputElement) || !editedValue({ target, run })) throw new Error('The current title edit requires human activation');
            target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));
            return;
        }
        if (target.matches('input, textarea')) throw new Error('Chat control is unavailable');
        target.click();
    }
    /** Confirm live visibility, then recheck the run and target identity before applying a DOM effect. */
    async function point(input: { handle: string; effect: (target: { element: Element }) => void }): Promise<void> {
        const { runId } = admitted({});
        const element = visible(input);
        const state = element && await driver.describeState?.({ handle: input.handle });
        if (admitted({}).runId !== runId) throw new Error('No live run is bound to this page');
        if (!state || state.visible === false || !element || visible(input) !== element || element.closest('[hidden]'))
            throw new Error('Control is unavailable to the page driver');
        input.effect({ element });
    }
    return { driver: {
        ...driver,
        /** Resolve only the clicked control for Jini's post-click scroll, using its live visibility checks. */
        async findExactElement(input) {
            if (isChatControl(input)) return [];
            const run = admitted({});
            const element = visible(input);
            const state = element && await driver.describeState?.(input);
            if (admitted({}).runId !== run.runId) throw new Error('No live run is bound to this page');
            return state && state.visible !== false && visible(input) === element
                ? [{ handle: input.handle, label: input.handle, labelTruncated: false, role: undefined, page: undefined }] : [];
        },
        async findElements(input, options) {
            const run = admitted({});
            const elements = await driver.findElements(input, options);
            // Discovery is async; the run may be revoked or replaced before it resolves.
            if (admitted({}).runId !== run.runId) throw new Error('No live run is bound to this page');
            return elements.filter(element => isValidElementHandle(element) && visible(element));
        },
        async listPages(input, options) { admitted({}); return driver.listPages(input, options); },
        async describeField(input) {
            if (input.handle === chatDisplayActionHandle) { displayStore(); return displayField; }
            if (input.handle === chatWatchPreferenceHandle) { watchMode(); return watchField; }
            if (isChatControl(input)) { admitted({ bound: true }); return chatControlField({ ...input, target: chatTarget(input) }); }
            admitted(input); return driver.describeField(input);
        },
        async describeState(input) {
            if (input.handle === chatDisplayActionHandle) return { text: '', field: displayField, value: JSON.stringify(displayStore().getSnapshot()) };
            if (input.handle === chatWatchPreferenceHandle) return { text: '', field: watchField, value: watchMode().getSnapshot().preference };
            if (isChatControl(input)) {
                const run = required.currentRun();
                if (disposed || !run?.frontendSessionId || run.expiresAt <= required.runtime.clock.now({})) return null;
                const target = chatTarget(input);
                return target ? chatControlState({ ...input, target, value: editedValue({ target, run }) }) : null;
            }
            admitted(input); return driver.describeState?.(input) ?? null;
        },
        highlight(input) { return point({ handle: input.handle, effect: actions.applyHighlight }); },
        scrollTo(input) { return point({ handle: input.handle, effect: actions.scrollToElement }); },
        async navigate(input) { admitted({}); return driver.navigate(input); },
        async click(input) {
            if (isChatControl(input)) { clickChat(input); return; }
            write({ ...input, click: true }); await driver.click(input);
        },
        async fill(input) {
            if (input.handle === chatWatchPreferenceHandle) {
                watchMode().preference({ value: watchPreferenceSchema.parse(input.text) });
                return;
            }
            if (isChatControl(input)) {
                const { target, run } = requireChatTarget(input);
                if (target instanceof HTMLTextAreaElement && target.value && editedValue({ target, run }) === undefined)
                    throw new Error('The current draft belongs to the operator');
                fillChatControl({ target, text: input.text });
                editedByRun.set(target, { ...run, text: input.text });
                return;
            }
            if (input.handle !== chatDisplayActionHandle) { write(input); await driver.fill(input); return; }
            const store = displayStore();
            if (input.text.length > 256) throw new Error('Invalid chat display settings');
            store.set(chatDisplaySchema.parse(JSON.parse(input.text)));
        },
        async selectOption(input, options) { write(input); await driver.selectOption(input, options); },
    }, async fill(input) { admitted(input); await driver.fill(input); },
    clearHighlight() { actions.clearHighlight({}); },
    dispose() { disposed = true; actions.clearHighlight({}); } };
}

/** Jini retains executed invocation IDs and closes the frontend attachment on disposal.
 * Transport must bind authenticated session/run identity before releasing invocation frames.
 * Read the current session ID at run-start; reconnects replace it. No local executor is added.
 */
export function bindPageActions(required: {
    runtime: Pick<StudioRuntime, 'abort' | 'timers'>;
    driver: StudioPageDriver; transport: FrontendSessionBridgeArgs;
    currentRun(): { runId: string; expiresAt: number; frontendSessionId?: string } | null;
    onBound(required: { runId: string; expiresAt: number; frontendSessionId: string }): void;
    onVoided(required: { runId: string; status: 'cancelled' | 'interrupted' }): void;
    onSurface(required: { input: unknown }): void;
    onError(required: { error: unknown }): void;
    onConnection?(required: { online: boolean }): void;
    watch?(required: { input: unknown }): Promise<unknown>;
}): FrontendSessionBridge & { sessionId(): string | undefined } {
    let sessionId: string | undefined;
    let currentSource: ReturnType<FrontendSessionBridgeArgs['openStream']> | undefined;
    const recovery = required.runtime.abort();
    let reconnecting: Promise<unknown> | undefined;
    // Jini 0.7.4 uses discovery in page.click solely to reveal the exact clicked handle.
    // Retire this adapter when Jini can reveal a clicked handle without discovery.
    const clickDriver: PageDriver = { ...required.driver, findElements(_input, filter) {
        return filter?.query ? required.driver.findExactElement({ handle: filter.query }) : Promise.resolve([]);
    } };
    const transport = { ...required.transport, openStream: (input: { url: string }) => {
        // Jini uses repeated capability fields; OM's HTTP boundary accepts unique fields only.
        const url = new URL(input.url, 'http://om.invalid');
        const capabilities = url.searchParams.getAll('capability').filter(id => id === watchCapability || PAGE_CAPABILITIES.some(capability => capability.id === id));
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
                    required.onConnection?.({ online: true });
                }
                if (accepted.type === 'bound') required.onBound(accepted.binding);
                if (accepted.type === 'voided') required.onVoided(accepted.binding);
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
            capabilityIds: PAGE_CAPABILITIES.map(capability => capability.id),
            execute: (input, options) => executePageCapability({ ...input, driver: input.capabilityId === 'page.click' ? clickDriver : required.driver }, options),
        },
        onError: error => {
            required.onError({ error });
            if (recovery.signal.aborted || reconnecting) return;
            // One bounded Jini retry schedule per outage; repeated errors share the same recovery.
            reconnecting = retryWhileUnreachable({ load: () => bridge.rebind({ signal: recovery.signal }), signal: recovery.signal,
                isUnreachable: () => !recovery.signal.aborted }, {
                wait: ({ ms, signal }) => required.runtime.timers.wait({ delayMs: ms, signal }),
            }).catch(error => { if (!recovery.signal.aborted) required.onError({ error }); })
                .finally(() => { reconnecting = undefined; });
        } });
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
    if (invocation.success && invocation.data.capabilityId !== watchCapability && !PAGE_CAPABILITIES.some(capability => capability.id === invocation.data.capabilityId))
        return { ok: false, reason: 'Unsupported frontend capability' };
    return { ok: true, type: surface.success ? 'surface' : 'invocation' };
}
type FrontendFrame = { ok: true; type: 'attached'; sessionId: string }
    | { ok: true; type: 'bound'; binding: { runId: string; expiresAt: number; frontendSessionId: string } }
    | { ok: true; type: 'voided'; binding: { runId: string; status: 'cancelled' | 'interrupted' } }
    | { ok: true; type: 'surface' | 'invocation' } | { ok: false; reason: string };
const frontendControlSchema = z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('attached'), sessionId: idSchema, bindToken: z.string().min(1).max(8192) }),
    z.strictObject({ type: z.literal('bound'), runId: idSchema, expiresAt: z.number().int().nonnegative(), frontendSessionId: idSchema }),
    z.strictObject({ type: z.literal('voided'), runId: idSchema, frontendSessionId: idSchema, status: z.enum(['cancelled', 'interrupted']) }),
]);
/** Control frames must refer to this attachment; the session owns the run-start/terminal state. */
function checkedFrontendControl(required: { control: z.infer<typeof frontendControlSchema>; sessionId?: string }): FrontendFrame {
    const control = required.control;
    if (control.type === 'attached') return { ok: true, type: 'attached', sessionId: control.sessionId };
    if (control.frontendSessionId !== required.sessionId) return { ok: false, reason: 'Frontend control belongs to another attachment' };
    return control.type === 'bound' ? { ok: true, type: 'bound', binding: control } : { ok: true, type: 'voided', binding: control };
}
/** Invocation/surface identity is independent of Jini's component or page argument schemas. */
function matchesFrontendRun(required: { frame: { runId: string; frontendSessionId: string } | null; sessionId?: string; run: { runId: string; frontendSessionId?: string } | null }): boolean {
    return required.frame !== null && required.run !== null && required.frame.runId === required.run.runId
        && required.frame.frontendSessionId === required.sessionId && required.frame.frontendSessionId === required.run.frontendSessionId;
}
