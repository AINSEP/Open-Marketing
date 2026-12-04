import { useT, type I18nContextValue } from '@jini-ai/ui';
import { agentHandleSegment } from '@jini-ai/core/agent-handles';
/** OM supplies server state and effects; Jini owns composer, transcript, pickers and display. */
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent, RefObject } from 'react';
import { useChatPane, type ChatPermissionsPort, type ExtEventRendererRegistry } from '@jini-ai/chat/react';
import type { DockSettingsMenuSection } from '@jini-ai/admin/shell/components/AssistantDock/dock-header-rules';
import type { SelectedAgentPluginTrayProps } from '@jini-ai/admin/shell/components/AssistantDock/SelectedAgentPluginTray';
import { createDaemonAttachmentUploader } from '@jini-ai/chat/react/chat-pane';
import type { ChatPaneProps } from '@jini-ai/chat/react/chat-pane';
import { chatAttachmentSchema, addonListSchema, parseBoundary, addonZipExtension, addonPackageMaxBytes, chatUploadKind, chatDocumentMaxBytes, chatImageMaxBytes, chatMaxAttachments, chatMaxAttachmentBytes, chatMaxImages } from '@open-marketing/contracts';
import type { AddonSummary } from '@open-marketing/contracts';
import { usePortSnapshot } from '../../shared/ui/index.js';
import type { ChatSession, ChatState } from '../../features/chat-run/index.js';
import { localizedChatTransport, redactChatText, type WatchMode } from '../../features/chat-run/index.js';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { isSafeUiValue } from '../../shared/api/index.js';
import { useStudioChartProviders } from '../../features/chart-providers/index.js';
import type { StudioChartHost, ChartProviderRegistry } from '../../features/chart-providers/index.js';
import { useOMChatRuntime } from './OMChatRuntime.hooks.js';
import { useTokenPaste } from './token-paste.hooks.js';
import { useChatDisplay } from './chat-display.hooks.js';
import { queuedMessageSelector, useDockDraft } from './dock-draft.hooks.js';
import type { ChatDisplay } from '../../shared/ui/chat-display.js';
import { useDockDialogs, useDockFab, useWatchControls } from './dock-chrome.hooks.js';
import { useOMChatHistory } from './dock-history.hooks.js';
import { savedMessages, useDockRegistry } from './dock-transcript.hooks.js';

export { savedMessages, slotIdentity } from './dock-transcript.hooks.js';
export interface OMChatPaneProps { readonly watch?: WatchMode; readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null; readonly display?: ChatDisplay; readonly charts?: { host: StudioChartHost; revision: number | string }; readonly session: ChatSession; readonly api: StudioApiPort; readonly runtime: StudioRuntime; readonly sample: boolean; readonly available: boolean; readonly open: boolean; readonly toggle: () => void }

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
  readonly mountPane: boolean;
  readonly tokenPaste: ReturnType<typeof useTokenPaste>;
  readonly state: ChatState; readonly busy: boolean; readonly pane: ChatPaneProps;
  readonly panelRef: RefObject<HTMLElement | null>; readonly fab: ReturnType<typeof useDockFab>;
  readonly watch: ReturnType<typeof useWatchControls>;
  readonly keyDown: (event: KeyboardEvent<HTMLElement>) => void;
  readonly click: (event: MouseEvent<HTMLElement>) => void;
  readonly history: ReturnType<typeof useOMChatHistory>; readonly subagents: boolean; readonly title: string;
  readonly registry: ExtEventRendererRegistry;
  readonly keys: ReturnType<typeof useDockDialogs>['keys'];
  readonly settings: ReturnType<typeof useDockDialogs>['settings'];
  readonly displaySections: DockSettingsMenuSection[];
  readonly menuSections: DockSettingsMenuSection[];
  readonly selectedPlugins: readonly { pluginRefId: string; label: string }[];
  readonly selectedPluginHandles: string;
  readonly removePlugin: SelectedAgentPluginTrayProps['onRemove'];
  readonly serverEffort: { options: ReturnType<typeof useOMChatRuntime>['effortOptions']; value: string; onChange(input: { value: string }): void; disabled: boolean } | null;
  readonly secureText: string; readonly navigationText: string; readonly modeText: string; readonly statusNotice: string; readonly attachmentNotice: string;
}
/** Jini's real + menu is its discovery menu; its plusMenuItems slot only draws buttons in the composer row. */
const connectAccountItem = { id: 'om-connect-account', label: 'Connect an account' };
const imageTypes = ['image/png', 'image/jpeg', 'image/webp'];
const attachmentAccept = [...imageTypes, '.pdf', '.csv', '.txt', '.md', '.markdown', '.json', '.zip'].join(',');
/** Permission presentation never creates another approval policy. */
export const chatPermissions: ChatPermissionsPort = { enabled: false, canEdit: false, capabilities: [],
  unavailableReason: 'Open Marketing manages tool permissions. Local CLI runs use a read-only sandbox. Each action that increases ad spend requires approval.', onChange() {} };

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
  const draft = useDockDraft({ ...required, state, panelRef });
  const fab = useDockFab({ panelRef, open: required.open, storage: required.storage, onToggle: draft.toggle });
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
  const { keys, settings } = useDockDialogs({ open: required.open, panelRef });
  const watch = useWatchControls(required);
  const display = useChatDisplay({ storage: required.storage, store: required.display }, { watch: watch.section, showSettings: settings.show });
  const registry = useDockRegistry(required);
  useEffect(() => {
    if (required.open) { setOpened(true); panelRef.current?.focus(); }
    if (wasOpen.current && !required.open) fab.ref.current?.focus();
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
  const history = useOMChatHistory({ state, session: required.session, busy, open: required.open, loading: required.available && !required.sample });
  const keyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (!event.currentTarget.contains(event.target as Node)) return;
    // A modal dialog closes itself on Escape; the key must not close the dock behind it.
    if ((event.target as Element).closest('dialog')) return;
    const historyTrigger = event.currentTarget.querySelector<HTMLButtonElement>('.jini-conv-trigger[aria-expanded="true"]');
    // Jini closes the history menu with its document key handler.
    if (historyTrigger) { historyTrigger.focus(); return; }
    if (event.currentTarget.querySelector('.jini-assistant-dock-icon-button[aria-expanded="true"], .jini-runtime-dropup, .jini-composer-discovery-menu, .jini-composer-slash-menu, .om-chat-effort [aria-expanded="true"]')) return;
    event.stopPropagation(); draft.toggle();
  };
  const selectedPlugins = selected.map(addon => ({ pluginRefId: addon.id, label: addon.name }));
  const selectedPluginHandles = selected.map(addon => agentHandleSegment({ value: addon.id })).join(' ');
  const removePlugin: SelectedAgentPluginTrayProps['onRemove'] = id => setSelected(current => current.filter(item => item.id !== id));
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
    placeholder: t('Ask the assistant to do something…'), ...display.pane, agentHandle: 'chat',
    runContext: () => ({ pluginInstructions: selected.map(addon => addon.name + ' (' + addon.id + ')') }),
    composerSlots: { discoveryGroups, onDiscoverySelect },
    ...(required.api.attachments && !required.sample ? {
      uploadAttachments: upload,
      attachmentAccept,
    } : {}),
  };
  return { mountPane: required.open || opened, keys, tokenPaste, state, busy, pane, serverEffort: runtime.executionMode === 'api' ? { options: runtime.effortOptions, value: runtime.effort, onChange: runtime.changeEffort, disabled: running } : null, panelRef, watch, fab, keyDown, click, history, subagents: runtime.subagents, registry, settings, displaySections: display.sections, menuSections: display.menu, selectedPlugins, selectedPluginHandles, removePlugin,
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

/** Share the existing chart host, including its table fallback, across every surface. */
export function usePluginOMChatPane(required: OMChatPaneProps & { charts: NonNullable<OMChatPaneProps['charts']> }): OMChatPaneModel {
  const snapshot = useStudioChartProviders(required.charts);
  return useOMChatPane({ ...required, providers: snapshot.providers });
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
