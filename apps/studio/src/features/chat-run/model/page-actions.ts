/** Browser binding only: Jini owns execution, frontend attachment and invocation deduplication. */
import { z } from 'zod';
import { chatDisplayActionHandle, chatDisplaySchema, chatWatchPreferenceHandle, studioToolFailureText, watchPreferenceSchema, type Outcome } from '@open-marketing/contracts';
import { createDomPageDriver, createPageEffects, type DomPageDriverRequired, type PageEffectsRequired } from '@jini-ai/agentic/dom';
import { isValidElementHandle, resolveHandleSelector } from '@jini-ai/core/agent-handles';
import type { PageDriver, PageScrollInput } from '@jini-ai/agentic';
import type { StudioRuntime } from '../../../shared/api/index.js';
import type { ChatDisplay } from '../../../shared/ui/chat-display.js';
import { accountSetupLinks, WORKSPACE_CANVAS_HANDLE } from '../../../shared/navigation/index.js';
import { frontmostModal, renderedOnPage } from '../../../shared/ui/page-visibility.js';
import { chatControl, chatControlField, chatControlState, fillChatControl, isChatControl, watchPreferenceElement } from './chat-page-controls.js';
import { stageAllowanceOwnerHandoff } from '../../../shared/ui/allowance-owner-handoff.js';

type WatchPreference = z.infer<typeof watchPreferenceSchema>;

type ThemePackAction = (required: { input: unknown }) => Outcome<unknown>;

export type StudioPageDriver = PageDriver & {
    themePackAction?(required: { input: unknown }, optional?: { signal?: AbortSignal }): unknown;
    stageAllowance?(input: { text: unknown }, options?: { signal?: AbortSignal }): ReturnType<typeof stageAllowanceOwnerHandoff>;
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

/** Bind the handle to its exact in-app destination. Connector forms and sign-in have separate controls. */
function accountSetupClick({ element, handle }: { element: Element; handle: string }): boolean {
    if (!element.matches('.overview a[href]:not([target], [download])')) return false;
    // A background link must not dismiss or bypass an open modal.
    const modal = frontmostModal({ doc: element.ownerDocument });
    if (modal && !modal.contains(element)) return false;
    const href = element.getAttribute('href');
    return Object.values(accountSetupLinks).some(link => link.handle === handle && link.href === href);
}

/** The desktop shell scrolls its canvas. Mobile uses the document viewport. */
function studioScrollTarget({ root, input }: { root: DomPageDriverRequired['root']; input: PageScrollInput }): PageScrollInput {
    if (input.handle) return input;
    const canvas = root.querySelector(resolveHandleSelector({ handle: WORKSPACE_CANVAS_HANDLE }));
    return canvas && canvas.clientHeight > 0 && canvas.scrollHeight > canvas.clientHeight
        ? { ...input, handle: WORKSPACE_CANVAS_HANDLE } : input;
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
    themePackAction?: ThemePackAction;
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
            throw new Error(studioToolFailureText.localRunUnavailable);
        if (input.handle && !visible({ handle: input.handle }))
            throw new Error(studioToolFailureText.localControlUnavailable);
        return run;
    }
    function write(input: { handle: string; click?: true }): void {
        admitted({});
        const element = visible(input, { write: true });
        if (!element) throw new Error(studioToolFailureText.localControlUnavailable);
        if (!required.localWriteHandles.has(input.handle) && !(input.click && (mediaClick({ ...input, element }) || accountSetupClick({ ...input, element }))))
            throw new Error(input.click ? studioToolFailureText.localControlOnly : 'Use the tool catalog for this business action');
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
        if (admitted({}).runId !== runId) throw new Error(studioToolFailureText.localRunUnavailable);
        if (!state || state.visible === false || !element || visible(input) !== element || element.closest('[hidden]'))
            throw new Error(studioToolFailureText.localControlUnavailable);
        input.effect({ element });
    }
    function themePackAction(input: { input: unknown }, options: { signal?: AbortSignal } = {}): unknown {
        options.signal?.throwIfAborted();
        admitted({ bound: true });
        const result = required.themePackAction?.(input);
        if (!result) throw new Error('Theme pack settings are unavailable.');
        if (!result.ok) throw new Error(result.error.message);
        return result.value;
    }
    return { driver: {
        ...driver,
        themePackAction: required.themePackAction ? themePackAction : undefined,
        stageAllowance({ text }, options) {
            const run = admitted({ bound: true });
            return stageAllowanceOwnerHandoff({ text, root: required.dom.root, active: () => {
                const current = required.currentRun();
                return !disposed && current?.runId === run.runId && current.frontendSessionId === run.frontendSessionId
                    && current.expiresAt > required.runtime.clock.now({});
            } }, options);
        },
        /** Resolve only the clicked control for Jini's post-click scroll, using its live visibility checks. */
        async findExactElement(input) {
            if (isChatControl(input)) return [];
            const run = admitted({});
            const element = visible(input);
            const state = element && await driver.describeState?.(input);
            if (admitted({}).runId !== run.runId) throw new Error(studioToolFailureText.localRunUnavailable);
            return state && state.visible !== false && visible(input) === element
                ? [{ handle: input.handle, label: input.handle, labelTruncated: false, role: undefined, page: undefined }] : [];
        },
        async findElements(input, options) {
            const run = admitted({});
            const elements = await driver.findElements(input, options);
            // Discovery is async; the run may be revoked or replaced before it resolves.
            if (admitted({}).runId !== run.runId) throw new Error(studioToolFailureText.localRunUnavailable);
            const published = elements.filter(element => isValidElementHandle(element) && visible(element));
            const preference = required.watchMode && watchPreferenceElement({ root: required.dom.root, filter: options });
            return run.frontendSessionId && preference ? [preference, ...published] : published;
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
        scroll(input, options) {
            const target = studioScrollTarget({ root: required.dom.root, input });
            admitted(target);
            return driver.scroll!(target, options);
        },
        goBack(input, options) { admitted({}); return driver.goBack!(input, options); },
        pressKey(input, options) {
            if (!input.handle) throw new Error('Choose a published local control for the key');
            write({ handle: input.handle });
            return driver.pressKey!(input, options);
        },
        async waitFor(input, options) {
            const run = admitted({});
            const canvas = required.dom.root.querySelector('[data-agent-page]');
            const isCanvas = 'handle' in input.target && input.target.handle === WORKSPACE_CANVAS_HANDLE;
            const reader = canvas && !isCanvas ? createDomPageDriver({ root: canvas, pages: {} }) : driver;
            const result = await reader.waitFor!(input, options);
            if (admitted({}).runId !== run.runId) throw new Error(studioToolFailureText.localRunUnavailable);
            return result;
        },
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
    clearHighlight: actions.clearHighlight,
    dispose() { disposed = true; actions.dispose(); } };
}
