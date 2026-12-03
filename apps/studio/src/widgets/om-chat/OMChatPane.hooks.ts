import { useI18n, useT, type I18nContextValue } from '@jini-ai/ui';
/** OM supplies server state and effects; Jini owns composer, transcript, pickers and display. */
import { createContext, createElement, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent, RefObject } from 'react';
import type { SecretReveal, SecretRevealOptional, SecretRevealRequired } from '@jini-ai/ui/react-kit';
import { formatUsageCost } from '@jini-ai/chat';
import type { AgentEvent, ChatMessage as JiniMessage } from '@jini-ai/chat';
import { clampChatFabToViewport, createExtEventRendererRegistry, useChatFabDrag, useChatSettingsDialog } from '@jini-ai/chat/react';
import type { ConversationListProps, ConversationTitleProps, ChatPermissionsPort, ExtEventRendererRegistry, ExtEventRenderProps, ChatSettingsSection } from '@jini-ai/chat/react';
import { createDaemonAttachmentUploader } from '@jini-ai/chat/react/chat-pane';
import type { ChatPaneProps } from '@jini-ai/chat/react/chat-pane';
import { assistantUsageSchema, chatAttachmentSchema, addonListSchema, parseBoundary, addonZipExtension, addonPackageMaxBytes, chatUploadKind, chatDocumentMaxBytes, chatImageMaxBytes, chatMaxAttachments, chatMaxAttachmentBytes, chatMaxImages } from '@open-marketing/contracts';
import type { AddonSummary } from '@open-marketing/contracts';
import { usePortSnapshot } from '../../shared/ui/index.js';
import type { ChatSession, ChatState } from '../../features/chat-run/index.js';
import { localizedChatTransport, redactChatText, usageEvents, sampleReplyUsage } from '../../features/chat-run/index.js';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { isSafeUiValue } from '../../shared/api/index.js';
import { ChatApproval } from './ChatApproval.js';
import { A2uiSurface } from './A2uiSurface.js';
import { useStudioChartProviders } from '../../features/chart-providers/index.js';
import type { StudioChartHost, ChartProviderRegistry } from '../../features/chart-providers/index.js';
import { useOMChatRuntime } from './OMChatRuntime.hooks.js';
import { registerMcpUiSurfaceRenderer, createMcpUiToolCaller, useChatPane } from '@jini-ai/chat/react';
import { sandboxProxyUrl } from './sandbox-proxy-url.js';
import { useTokenPaste } from './token-paste.hooks.js';
import { useChatDisplay } from './chat-display.hooks.js';
import { queuedMessageSelector, useDockDraft } from './dock-draft.hooks.js';
import type { ChatDisplay } from '../../shared/ui/chat-display.js';

import { useWatchState, watchPreferences, type WatchMode } from '../../features/chat-run/index.js';
export interface OMChatPaneProps { readonly watch?: WatchMode; readonly doc?: Document; readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null; readonly display?: ChatDisplay; readonly charts?: { host: StudioChartHost; revision: number | string }; readonly session: ChatSession; readonly api: StudioApiPort; readonly runtime: StudioRuntime; readonly sample: boolean; readonly available: boolean; readonly open: boolean; readonly toggle: () => void }

export const StudioChatSession = createContext<ChatSession | null>(null);

/** Keep Jini's observer attached until the server settles the selected run. */
export function useStudioChatPane(input: Parameters<typeof useChatPane>[0]): ReturnType<typeof useChatPane> {
  const pane = useChatPane(input);
  const session = useContext(StudioChatSession);
  function cancel(): void {
    if (session?.currentRun()) void session.cancel();
    else pane.conversation.cancel();
  }
  return { ...pane, conversation: { ...pane.conversation, cancel } };
}
export interface OMChatPaneModel {
  readonly toggle: () => void;
  readonly mountPane: boolean;
  readonly tokenPaste: ReturnType<typeof useTokenPaste>;
  readonly state: ChatState; readonly busy: boolean; readonly pane: ChatPaneProps;
  readonly panelRef: RefObject<HTMLElement | null>; readonly fab: ReturnType<typeof useChatFabDrag> & { onClick: (event: MouseEvent<HTMLButtonElement>) => void };
  readonly overlayContainer: () => HTMLElement | null;
  readonly keyDown: (event: KeyboardEvent<HTMLElement>) => void;
  readonly click: (event: MouseEvent<HTMLElement>) => void;
  readonly history: ReturnType<typeof useOMChatHistory>; readonly subagents: boolean; readonly title: string;
  readonly registry: ExtEventRendererRegistry;
  readonly keys: { open: boolean; show(): void; close(): void };
  readonly settings: Omit<ReturnType<typeof useChatSettingsDialog>, 'show'> & { show: () => void };
  readonly displaySections: readonly ChatSettingsSection[];
  readonly selectedPlugins: readonly { id: string; label: string; removeLabel: string; remove: () => void }[];
  readonly serverEffort: { options: readonly { id: string; label: string }[]; value: string; change: import('react').ChangeEventHandler<HTMLSelectElement>; disabled: boolean } | null;
  readonly secureText: string; readonly navigationText: string; readonly modeText: string; readonly statusNotice: string; readonly attachmentNotice: string;
}
/** Jini's real + menu is its discovery menu; its plusMenuItems slot only draws buttons in the composer row. */
const connectAccountItem = { id: 'om-connect-account', label: 'Connect an account' };
const fabPositionKey = 'om.chat-fab.v1';
const imageTypes = ['image/png', 'image/jpeg', 'image/webp'];
const attachmentAccept = [...imageTypes, '.pdf', '.csv', '.txt', '.md', '.markdown', '.json', '.zip'].join(',');
/** Permission presentation never creates another approval policy. */
export const chatPermissions: ChatPermissionsPort = { enabled: false, canEdit: false, capabilities: [],
  unavailableReason: 'Open Marketing manages tool permissions. Local CLI runs use a read-only sandbox. Each action that increases ad spend requires approval.', onChange() {} };

/** Jini's UiKit delegates local secret visibility to the host. Clearing a saved value remasks it. */
export function useStudioSecretReveal(required: SecretRevealRequired, optional?: SecretRevealOptional): SecretReveal {
  const [localReveal, setLocalReveal] = useState(false);
  const empty = required.value === '';
  useEffect(() => { if (empty) setLocalReveal(false); }, [empty]);
  const revealed = optional?.revealed ?? localReveal;
  function toggle() {
    if (optional?.revealed === undefined) setLocalReveal(!revealed);
    optional?.onRevealedChange?.(!revealed);
  }
  return { revealed, inputType: revealed ? 'text' : 'password', toggleLabel: revealed ? required.labels.hide : required.labels.show, toggle };
}

/** Keep the composer mounted after first use so closing the dock preserves draft and queue state.
 * Effects use the existing owner API and cancel stale reads on unmount.
 * @complexity O(messages + add-ons), bounded by the session and one <=100 add-on page.
 */
export function useOMChatPane(required: OMChatPaneProps & { providers?: ChartProviderRegistry }): OMChatPaneModel {
  const t = useT();
  const currentText = useRef(t);
  useLayoutEffect(() => { currentText.current = t; }, [t]);
  const state = usePortSnapshot(required.session);
  const panelRef = useRef<HTMLElement>(null), wasOpen = useRef(false);
  const [opened, setOpened] = useState(required.open);
  const overlayContainer = () => panelRef.current?.ownerDocument.body ?? null;
  const draft = useDockDraft({ ...required, state, panelRef });
  // Jini owns the drag gesture. Only validated viewport coordinates are persisted.
  const tap = useRef(false);
  const drag = useChatFabDrag({ onClick: () => { tap.current = true; } });
  const [saved] = useState<ReturnType<typeof clampChatFabToViewport> | null>(() => {
    try {
      const raw = required.storage?.getItem(fabPositionKey);
      if (!raw || raw.length > 128) return null;
      const position = JSON.parse(raw);
      return Number.isFinite(position?.x) && Number.isFinite(position?.y) ? position : null;
    } catch { return null; }
  });
  const [position, setPosition] = useState(saved);
  useLayoutEffect(() => {
    const source = drag.position ?? saved;
    if (!source || required.open) return;
    const resize = () => {
      const button = drag.buttonRef.current;
      if (button) setPosition(clampChatFabToViewport({ position: source, size: { width: button.offsetWidth, height: button.offsetHeight } }));
    };
    resize();
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [required.open, drag.position, drag.buttonRef, saved]);
  useEffect(() => {
    if (!drag.position || required.open) return;
    try { required.storage?.setItem(fabPositionKey, JSON.stringify(drag.position)); }
    catch { /* Drag still works for this session. */ }
  }, [drag.position, required.open, required.storage]);
  const onPointerDown: typeof drag.onPointerDown = event => {
    tap.current = false;
    if (event.button === 0 && typeof event.currentTarget.setPointerCapture === 'function') drag.onPointerDown(event);
  };
  const onClick = (event: MouseEvent<HTMLButtonElement>): void => {
    if (event.detail === 0 || tap.current || typeof event.currentTarget.setPointerCapture !== 'function') draft.toggle();
    tap.current = false;
  };
  const fab = { ...drag, position, onPointerDown, onClick };
  const tokenPaste = useTokenPaste({ session: required.session, panelRef });
  // Jini passes the same upload refs to startRun. A queue move retains those refs until acceptance.
  const quota = useMemo(() => ({ count: 0, images: 0, refs: new WeakSet<object>() }),
    [required.session, state.transcriptVersion]);
  useLayoutEffect(() => required.session.bindConversationPane({ canSwitch: () => required.open && quota.count === 0 && !draft.hasInput() }),
    [required.session, required.open, quota, draft.hasInput]);
  const [overLimit, setOverLimit] = useState<{ quota: typeof quota; message: string } | null>(null);
  const attachmentApi = required.api.attachments;
  const uploader = useMemo(() => {
    if (!attachmentApi) return null;
    const cleanupAttempted = new Set<string>();
    const fetch: typeof globalThis.fetch = async (input, init) => {
      // Jini supplies the File and its composed abort signal to this owner API adapter.
      if (init?.method === 'DELETE') {
        const { batchId } = JSON.parse(String(init.body)) as { batchId: string };
        cleanupAttempted.add(batchId);
        const result = await attachmentApi.rollback?.({ batchId, signal: init.signal ?? undefined });
        return new Response(null, { status: result?.ok ? 204 : 503 });
      }
      const batchId = new URLSearchParams(String(input).split('?')[1]).get('batch');
      if (!batchId || !(init?.body instanceof File) || !init.signal) return new Response(null, { status: 400 });
      const result = await attachmentApi.upload({ file: init.body, batchId, signal: init.signal });
      if (!result.ok) return Response.json({ error: result.error }, { status: 400 });
      const ref = chatAttachmentSchema.safeParse(result.value);
      return ref.success ? Response.json({ attachment: ref.data }) : new Response(null, { status: 502 });
    };
    return { cleanupAttempted, upload: createDaemonAttachmentUploader({ baseUrl: '', fetch }, {
      maxAttachmentBytes: addonPackageMaxBytes, maxAttachmentCount: chatMaxAttachments, maxBatchBytes: chatMaxAttachmentBytes, concurrency: 1,
    }) };
  }, [attachmentApi]);
  const transport = useMemo<ChatPaneProps['transport']>(() => {
    const localized = localizedChatTransport({ transport: required.session.transport, t: (key, vars) => currentText.current(key, vars) });
    return {
      ...localized,
      async startRun(input, handlers) {
        const receipt = await localized.startRun(input, handlers);
        for (const attachment of input.attachments ?? []) {
          if (!quota.refs.delete(attachment)) continue;
          quota.count--;
          quota.images -= Number(attachment.kind === 'image');
        }
        return receipt;
      },
    };
  }, [required.session, quota]);
  const upload: NonNullable<ChatPaneProps['uploadAttachments']> = async (files, options) => {
    if (!uploader) return [];
    setOverLimit(null);
    validateAttachmentFiles({ files, t });
    const count = files.length;
    const images = files.filter(file => chatUploadKind({ name: file.name }) === 'media').length;
    const message = quota.count + count > chatMaxAttachments ? 'Attach at most ten files.'
      : quota.images + images > chatMaxImages ? 'Attach at most four images.' : null;
    if (message) {
      // Jini pauses the next-turn queue on upload errors. Report quota here and return no refs.
      setOverLimit({ quota, message });
      return [];
    }
    const signal = options?.signal ?? required.runtime.abort().signal;
    const batchId = required.runtime.ids.next({});
    quota.count += count;
    quota.images += images;
    let held = true;
    const release = () => {
      if (!held) return;
      quota.count -= count;
      quota.images -= images;
      held = false;
    };
    signal.addEventListener('abort', release, { once: true });
    try {
      const attachments = await uploader.upload(files, { batchId, signal });
      if (signal.aborted) throw new Error(t('Attachment upload cancelled.'));
      for (const attachment of attachments) quota.refs.add(attachment);
      return attachments;
    } catch (error) {
      release();
      // 0.6.23 skips DELETE when the first POST fails before an acknowledgement.
      if (!uploader.cleanupAttempted.has(batchId)) await attachmentApi?.rollback?.({ batchId }).catch(() => undefined);
      throw error;
    } finally {
      signal.removeEventListener('abort', release);
      uploader.cleanupAttempted.delete(batchId);
    }
  };
  // Jini 0.6.23 has no host removal callback. Retire these selectors when the quota seam ships.
  const click = (event: MouseEvent<HTMLElement>): void => {
    const target = event.target as Element;
    const chip = target.closest('[data-testid="composer-attachment-tray"] .jini-attachment-remove')?.closest<HTMLElement>('[data-attachment-kind]');
    const queued = target.closest('.jini-chat-pane__queued-cancel')?.closest(queuedMessageSelector);
    if (chip) {
      quota.count--;
      quota.images -= Number(chip.dataset.attachmentKind === 'image');
      setOverLimit(null);
    }
    if (queued) {
      const chips = Array.from(queued.querySelectorAll('.jini-message-attachment-chip'));
      quota.count -= chips.length;
      quota.images -= chips.filter(item => chatUploadKind({ name: item.textContent ?? '' }) === 'media').length;
      setOverLimit(null);
    }
    // A restored Jini chip has no in-memory File. Use the saved message's scoped document ID.
    const sent = target.closest('.jini-message-attachment-chip');
    const row = sent?.closest<HTMLElement>('.jini-message-user[data-message-id]');
    if (row && sent) {
      const index = Array.from(row.querySelectorAll('.jini-message-attachment-chip')).indexOf(sent);
      const attachment = state.messages.find(message => message.id === row.dataset.messageId)?.attachments?.[index];
      if (attachment?.kind === 'file' && !addonZipExtension.test(attachment.name) && required.api.media) {
        event.stopPropagation();
        window.open(required.api.media.contentUrl({ id: attachment.path }), '_blank', 'noopener');
      }
    }
    tokenPaste.click(event);
  };
  const [addons, setAddons] = useState<readonly AddonSummary[]>([]);
  const [selected, setSelected] = useState<readonly AddonSummary[]>([]);
  const display = useChatDisplay({ storage: required.storage, store: required.display });
  const [keysOpen, setKeysOpen] = useState(false);
  const keys = { open: keysOpen, show: () => setKeysOpen(true), close: () => setKeysOpen(false) };
  useEffect(() => { if (!required.open) setKeysOpen(false); }, [required.open]);
  const dialog = useChatSettingsDialog({});
  const settings = { ...dialog, show: () => dialog.show({}) };
  const registry = useMemo(() => {
    const owned = createExtEventRendererRegistry({});
    registerRenderers({ registry: owned, host: required, providers: required.providers });
    return owned;
  }, [required.api, required.runtime, required.sample, required.session, required.providers]);
  useLayoutEffect(() => registerRenderers({ registry, host: required, providers: required.providers }), [registry, required.api, required.runtime, required.sample, required.session, required.providers]);
  useEffect(() => {
    if (required.open) { setOpened(true); panelRef.current?.focus(); }
    if (wasOpen.current && !required.open) fab.buttonRef.current?.focus();
    wasOpen.current = required.open;
  }, [required.open]);
  useEffect(() => { if (required.available && !required.sample) void required.session.refresh(); }, [required.available, required.sample, required.session]);
  useEffect(() => {
    if (!required.api.addons || !required.available) return;
    const controller = required.runtime.abort();
    void required.api.addons.list({ query: { limit: 100 }, signal: controller.signal }).then(result => {
      if (!result.ok || controller.signal.aborted) return;
      const parsed = parseBoundary({ schema: addonListSchema, input: result.value });
      if (parsed.ok && isSafeUiValue({ value: parsed.value, maxCharacters: 262144 })) setAddons(parsed.value.items.filter(addon => addon.enabled));
    });
    return () => controller.abort();
  }, [required.api, required.available, required.runtime]);
  const running = ['starting', 'running', 'cancelling'].includes(state.status);
  const busy = state.settingsPending || running;
  const runtime = useOMChatRuntime({ sample: required.sample, state, session: required.session, busy, available: required.available });
  const history = useOMChatHistory({ state, session: required.session, busy, loading: required.available && !required.sample });
  const keyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (!event.currentTarget.contains(event.target as Node)) return;
    // A modal dialog closes itself on Escape; the key must not close the dock behind it.
    if ((event.target as Element).closest('dialog')) return;
    const historyTrigger = event.currentTarget.querySelector<HTMLButtonElement>('.om-chat-history .jini-conv-trigger[aria-expanded="true"]');
    // Jini closes the history menu with its document key handler.
    if (historyTrigger) { historyTrigger.focus(); return; }
    if (event.currentTarget.querySelector('.jini-runtime-dropup, .jini-composer-discovery-menu, .jini-composer-slash-menu')) return;
    event.stopPropagation(); draft.toggle();
  };
  const selectedPlugins = selected.map(addon => ({ id: addon.id, label: addon.name, removeLabel: t('Remove {name}', { name: addon.name }), remove: () => setSelected(current => current.filter(item => item.id !== addon.id)) }));
  const discoveryGroups = [{ id: 'addons', label: t('Enabled add-ons'), items: addons.map(addon => ({ id: addon.id, label: addon.name, insertText: '', kind: addon.kind, description: addon.description })) },
    { id: 'connections', label: t('Connections'), items: [{ ...connectAccountItem, label: t(connectAccountItem.label) }] }];
  const onDiscoverySelect: NonNullable<NonNullable<ChatPaneProps['composerSlots']>['onDiscoverySelect']> = ({ item, source }) => {
    if (item.id === connectAccountItem.id) { window.location.hash = '#/addons/agent-plugins'; return source === 'slash' ? { draft: '' } : {}; }
    const addon = addons.find(candidate => candidate.id === item.id);
    if (addon) setSelected(current => current.some(candidate => candidate.id === addon.id) ? current : [...current, addon]);
  };
  const pane: ChatPaneProps = {
    redactUserText: redactChatText, useChatPaneHook: useStudioChatPane,
    transport, initialMessages: savedMessages({ state, sample: required.sample }),
    // Jini caches drafts verbatim when given an id; OM owns conversation identity and hydration.
    conversationId: null, initialDraft: draft.text, composerHandle: draft.handle,
    executionMode: runtime.executionMode, apiModeAvailable: runtime.apiModeAvailable, onExecutionModeChange: runtime.changeMode,
    byokRuntime: runtime.byokRuntime, onByokModelChange: runtime.byokChange, onRescanAgents: runtime.rescan, scanningAgents: runtime.scanning, daemonOnline: runtime.daemonOnline,
    agents: runtime.agents, selection: runtime.selection, onSelectionChange: runtime.change,
    workingDirectoryControlPlacement: 'none', agentPluginsMode: 'auto',
    // Typing never waits for CLI discovery or a selection save; the server still checks each send.
    disabled: !required.available || !(runtime.ready || runtime.checking),
    placeholder: t('Ask the assistant to do something…'), toolCallDisplay: display.display.tools, showUsageLine: display.display.done, showThinking: display.display.thinking,
    runContext: () => ({ pluginInstructions: selected.map(addon => addon.name + ' (' + addon.id + ')') }),
    composerSlots: { discoveryGroups, onDiscoverySelect },
    ...(required.api.attachments && !required.sample ? {
      uploadAttachments: upload,
      attachmentAccept,
    } : {}),
  };
  return { toggle: draft.toggle, mountPane: required.open || opened, keys, tokenPaste, state, busy, pane, serverEffort: runtime.executionMode === 'api' ? { options: runtime.effortOptions, value: runtime.effort, change: runtime.changeEffort, disabled: running } : null, panelRef, overlayContainer, fab, keyDown, click, history, subagents: runtime.subagents, registry, settings, displaySections: display.sections, selectedPlugins,
    title: history.title || state.messages.find(item => item.role === 'user')?.text.slice(0, 80) || t('Open Marketing assistant'),
    attachmentNotice: overLimit?.quota === quota ? t(overLimit.message) : '',
    secureText: t(state.secureNotice ?? '', state.secureNoticeVars), navigationText: navigationText({ state, t }), statusNotice: t(statusNotice({ state })), modeText: state.notice === 'Assistant selection could not be saved.' ? t(state.notice) : runtime.notice };
}

/** Check every file before the first POST. Server byte inspection remains authoritative. */
function validateAttachmentFiles(required: { files: File[]; t: I18nContextValue['t'] }): void {
  const { t } = required;
  required.files.forEach(file => {
    const kind = chatUploadKind({ name: file.name });
    if (kind === 'media' && !imageTypes.includes(file.type)) throw new Error(t('Attach a PNG, JPEG, WebP, PDF, CSV, TXT, Markdown or JSON file.'));
    if (!chatAttachmentSchema.shape.name.safeParse(file.name).success || !file.size) throw new Error(t('Each attachment needs a valid name and at least one byte.'));
    if (kind === 'document' && file.size > chatDocumentMaxBytes) throw new Error(t('Each document must be 10 MiB or smaller.'));
    if (kind === 'zip' && file.size > addonPackageMaxBytes) throw new Error(t('Choose a folder or ZIP up to 32 MiB and 4096 files.'));
    if (kind === 'media' && file.size > chatImageMaxBytes) throw new Error(t('Each image must be 25 MiB or smaller.'));
  });
}

/** Jini's positional callback ABI wraps the session's object-shaped history commands. */
function useOMChatHistory(required: { state: ChatState; session: ChatSession; busy: boolean; loading: boolean }) {
  const t = useT();
  const item = (conversation: ChatState['conversations'][number]) => conversationItem({ conversation, t });
  const items = required.state.conversations.map(item);
  const select: ConversationListProps['onSelect'] = id => { if (!required.busy) void required.session.selectConversation({ conversationId: id }); };
  const create: ConversationListProps['onCreate'] = async () => { if (!required.busy) await required.session.newConversation(); };
  const rename: ConversationListProps['onRename'] = async (id, title) => { if (!required.busy) await required.session.renameConversation({ conversationId: id, title }); };
  const renameActive: ConversationTitleProps['onRename'] = async title => {
    if (required.state.conversationId) await rename(required.state.conversationId, title);
  };
  const remove: ConversationListProps['onDelete'] = async id => { if (!required.busy) await required.session.deleteConversation({ conversationId: id }); };
  const search: NonNullable<ConversationListProps['onSearch']> = async query => (await required.session.searchConversations({ query })).map(item);
  const title = required.state.activeConversation?.title;
  const emptyState = required.state.historyStatus === 'failed' ? t('Chat history could not be loaded.')
    : required.loading && required.state.historyStatus === 'loading' ? t('Loading chat history…') : undefined;
  return { items, select, create, rename, renameActive, remove, search, title: title === 'New chat' ? null : title ?? null, emptyState };
}
function conversationItem({ conversation, t }: { conversation: ChatState['conversations'][number]; t: I18nContextValue['t'] }) {
  return { id: conversation.conversationId, title: conversation.title === 'New chat' ? t('New chat') : conversation.title,
    updatedAt: conversation.updatedAt, messageCount: conversation.messageCount };
}
/** Share the existing chart host, including its table fallback, across every surface. */
export function usePluginOMChatPane(required: OMChatPaneProps & { charts: NonNullable<OMChatPaneProps['charts']> }): OMChatPaneModel {
  const snapshot = useStudioChartProviders(required.charts);
  return useOMChatPane({ ...required, providers: snapshot.providers });
}
/** Convert validated history to Jini, including pending slots even before any assistant text.
 * Returns a fresh presentation transcript; session history and authority are unchanged.
 * @example savedMessages({ state, sample: false })
 * @complexity O(messages + cards + surfaces) time/space, bounded to 200/50/20 retained items.
 */
export function savedMessages(required: { state: ChatState; sample?: boolean }): JiniMessage[] {
  const messages = required.state.messages.map<JiniMessage>(message => ({ id: message.id, role: message.role, content: message.text, attachments: message.attachments,
    createdAt: message.createdAt, startedAt: message.startedAt, endedAt: message.endedAt,
    events: required.sample ? sampleUsage({ sample: true, message }) : message.usage ? [{ kind: 'text', text: message.text }, ...usageEvents({ usage: message.usage })] : undefined }));
  const slots: AgentEvent[] = [...(required.state.mcpSurfaces ?? []).map(surface => ({ kind: 'ext' as const, name: 'mcp-ui', data: surface.resource })),...required.state.cards.map(card => ({ kind: 'ext' as const, name: 'om.approval', data: { id: card.cardId } })),
    ...required.state.surfaces.map(surface => ({ kind: 'ext' as const, name: 'om.surface', data: { id: surface.runId + ':' + surface.surfaceId } }))];
  if (!slots.length) return messages;
  const last = messages.findLast(message => message.role === 'assistant');
  if (!last) return [...messages, { id: 'om-extensions', role: 'assistant', content: '', events: slots }];
  last.events = [...(last.events ?? [{ kind: 'text', text: last.content }]), ...slots];
  return messages;
}
/** Sample presentation evidence is confined to sample mode; it never enters a server request. */
function sampleUsage(required: { sample?: boolean; message: { role: string; text: string } }): AgentEvent[] | undefined {
  if (!required.sample || required.message.role !== 'assistant') return undefined;
  return [{ kind: 'text', text: required.message.text }, ...usageEvents({ usage: sampleReplyUsage, sample: true })];
}
/** Slot identities are generated from already-validated session state, never used as authority. */
export function slotIdentity(required: { data: unknown }): string | undefined {
  if (typeof required.data !== 'object' || required.data === null || !('id' in required.data)) return undefined;
  return typeof required.data.id === 'string' ? required.data.id : undefined;
}
function ApprovalSlot(required: { render: ExtEventRenderProps; host: OMChatPaneProps }) {
  const state = usePortSnapshot(required.host.session);
  const card = state.cards.find(item => item.cardId === slotIdentity({ data: required.render.events.at(-1) }));
  const watched = useWatchState({ watch: required.host.watch });
  return card && watched.card?.cardId !== card.cardId ? createElement(ChatApproval, { card, api: required.host.api, runtime: required.host.runtime, sample: required.host.sample, humanOnly: ['om_brand_save_draft', 'om_media_trash'].includes(String(card.arguments.tool)) }) : null;
}
function SurfaceSlot(required: { render: ExtEventRenderProps; host: OMChatPaneProps; providers?: ChartProviderRegistry }) {
  const state = usePortSnapshot(required.host.session);
  const surface = state.surfaces.find(item => item.runId + ':' + item.surfaceId === slotIdentity({ data: required.render.events.at(-1) }));
  return surface ? createElement(A2uiSurface, { surface, api: required.host.api, runtime: required.host.runtime, providers: required.providers,
    streaming: required.render.runStreaming, succeeded: required.render.runSucceeded, onPendingApproval: required.host.session.addSurfaceApproval }) : null;
}
/** A run failure already sits on its reply in the transcript; the footer only carries the rest. */
function statusNotice(required: { state: ChatState }): string {
  const { status, notice, transcriptNotice, cancellationNotice } = required.state;
  if (cancellationNotice) return cancellationNotice;
  if (notice === 'The assistant could not switch chats. Your current chat is still open.') return notice;
  if (notice === 'Conversation could not be safely loaded.') return 'Chat history could not be loaded.';
  return status === 'unavailable' && notice !== transcriptNotice ? notice : '';
}
function navigationText(required: { state: ChatState; t: I18nContextValue['t'] }): string {
  const { t } = required;
  const result = required.state.navigation;
  if (!result) return '';
  if (result.status === 'completed') return t('Opened {target} in this browser.', { target: result.target });
  if (result.status === 'failed') return t('Navigation failed: {reason}', { reason: t(result.error.message) });
  return t('Navigation pending browser acknowledgement.');
}

/** Creation-time registration makes the first memoized MessageRow see its slots. Layout-effect
 * setup replaces these entries and owns cleanup, including React StrictMode effect replay.
 */
function registerRenderers(required: { registry: ExtEventRendererRegistry; host: OMChatPaneProps; providers?: ChartProviderRegistry }): () => void {
  const dispose = [registerMcpUiSurfaceRenderer({ registry: required.registry,
    sandboxProxyUrl: sandboxProxyUrl({ location: window.location }),
    onToolCall: createMcpUiToolCaller({ baseUrl: '', fetch: postMcpUiAnswer }, { path: mcpUiAnswerPath }),
  }), required.registry.register({ name: 'om.approval', renderer: render => createElement(ApprovalSlot, { render, host: required.host }) }, { slotKey: slotIdentity }),
    required.registry.register({ name: 'om.usage-evidence', renderer: render => createElement(UsageEvidence, { data: render.events.at(-1) }) }),
    required.registry.register({ name: 'om.sample-usage', renderer: () => createElement(SampleUsageEvidence) }),
    required.registry.register({ name: 'om.surface', renderer: render => createElement(SurfaceSlot, { render, host: required.host, providers: required.providers }) }, { slotKey: slotIdentity })];
  return () => { dispose.forEach(unregister => unregister()); };
}

const mcpUiAnswerPath = '/api/frontend-sessions/mcp-ui/tool-calls';
/** Jini request ABI. Only the bound answer exchange may use this transport. */
const postMcpUiAnswer: typeof fetch = async (input, init) => {
  if (input !== mcpUiAnswerPath || init?.method !== 'POST') throw new Error('Invalid MCP-UI answer route');
  return window.fetch(mcpUiAnswerPath, { ...init, method: 'POST', credentials: 'same-origin', redirect: 'error' });
};

function SampleUsageEvidence() {
 const t = useT();
 return createElement('small', { className: 'om-usage-evidence' }, t('Sample timing and cost · no vendor call'));
}

function UsageEvidence(required: { data: unknown }) {
 const { t, locale } = useI18n();
 const parsed = assistantUsageSchema.pick({ costBasis: true, complete: true, totalCostUsdMicros: true }).safeParse(required.data);
 const data = parsed.success ? parsed.data : undefined;
 const text = data?.costBasis === 'reported' ? 'Cost reported by the CLI' : data?.costBasis === 'unavailable' ? 'Cost unknown' : 'Estimated cost / incomplete usage; totals include reported amounts only.';
 const total = data?.totalCostUsdMicros === undefined ? '' : t('total {amount}', { amount: usageCost({ locale, micros: data.totalCostUsdMicros }) });
 const partial = data?.costBasis !== 'estimated' && data?.complete === false ? t('Partial total') : '';
 return createElement('small', { className: 'om-usage-evidence' }, [t(text), total, partial].filter(Boolean).join(' · '));
}

function usageCost(required: { locale: string; micros: string }): string {
 const amount = Number(required.micros) / 1e6;
 if (required.locale === 'en') return formatUsageCost({ costUsd: amount });
 return new Intl.NumberFormat(required.locale, { style: 'currency', currency: 'USD', roundingMode: 'ceil' }).format(amount);
}

export function useWatchControls({ watch }: { watch?: WatchMode }) {
  const snapshot = useWatchState({ watch });
  return { ...snapshot, change(event: React.ChangeEvent<HTMLSelectElement>) {
    const value = watchPreferences.find(preference => preference === event.currentTarget.value);
    if (value) watch?.preference({ value });
  }, resume: watch?.resume, background: watch?.background };
}
