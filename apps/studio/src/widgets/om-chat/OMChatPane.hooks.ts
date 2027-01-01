import { useT, type I18nContextValue } from '@jini-ai/ui';
/** OM supplies server state and effects; Jini owns composer, transcript, pickers and display. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent, RefObject } from 'react';
import type { ChatAttachment } from '@jini-ai/chat';
import type { ExtEventRendererRegistry } from '@jini-ai/chat/react';
import { createDaemonAttachmentUploader } from '@jini-ai/chat/react/chat-pane';
import type { ComposerCapabilityProjection } from '@jini-ai/admin/screens/plugins/composer-capabilities';
import type { ChatPaneAgentSelection, ChatPaneProps } from '@jini-ai/chat/react/chat-pane';
import type { AppError } from '@open-marketing/contracts';
import { chatAttachmentSchema, addonPackageMaxBytes, chatUploadKind, chatDocumentMaxBytes, chatImageMaxBytes, chatMaxAttachments, chatMaxAttachmentBytes, chatMaxImages } from '@open-marketing/contracts';
import { usePortSnapshot } from '../../shared/ui/index.js';
import type { ChatSession, ChatState } from '../../features/chat-run/index.js';
import { localizedChatTransport, localizeChatRunNotice, type WatchMode } from '../../features/chat-run/index.js';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { useStudioChartProviders } from '../../features/chart-providers/index.js';
import type { StudioChartHost, ChartProviderRegistry } from '../../features/chart-providers/index.js';
import type { useStudioRuntimeInventory } from './runtime-inventory.hooks.js';
import { useOMChatRuntime } from './OMChatRuntime.hooks.js';
import { openSentAttachment } from './restored-attachment-preview.js';
import { useTokenPaste } from './token-paste.hooks.js';
import { useChatDisplay } from './chat-display.hooks.js';
import { useDockDraft } from './dock-draft.hooks.js';
import type { ChatDisplay } from '../../shared/ui/chat-display.js';
import { navigationText, skipUnavailableSettings, statusNotice, useDockDialogs, useDockFab, useRefreshAfterKeys, useWatchControls } from './dock-chrome.hooks.js';
import type { InstalledAddons } from '../../shared/api/installed-addons.hooks.js';
import { useDockAddons } from './dock-addons.hooks.js';
import { useDockBehavior } from './dock-behavior.hooks.js';
import { useDockReplyPreferences } from './dock-reply.hooks.js';
import { useOMChatHistory } from './dock-history.hooks.js';
import { savedMessages, useDockRegistry, type StudioChatBinding } from './dock-transcript.hooks.js';
import { useDrawnScreens, useSavedScreens } from './screens.hooks.js';
import { screenTransport, type ScreenAppConfig } from '../../features/screen-engines/index.js';

export { savedMessages, slotIdentity } from './dock-transcript.hooks.js';
export interface OMChatPaneProps { readonly workspace?: string; readonly fullPage?: boolean; readonly addonRevision?: number; readonly installedAddons?: InstalledAddons; readonly inventory?: ReturnType<typeof useStudioRuntimeInventory>; readonly deferDefault?: boolean; readonly sampleSelection?: ChatPaneAgentSelection; readonly onSampleSelection?: (selection: ChatPaneAgentSelection) => void; readonly focusRequest?: number; readonly watch?: WatchMode; readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null; readonly display?: ChatDisplay; readonly siteProvider?: string; readonly charts?: { host: StudioChartHost; revision: number | string }; readonly session: ChatSession; readonly api: StudioApiPort; readonly runtime: StudioRuntime; readonly sample: boolean; readonly available: boolean; readonly open: boolean; readonly toggle: () => void; readonly prefill?: { text: string }; readonly setupRequest?: number; readonly toggleSlot?: HTMLElement | null; readonly screens?: ScreenAppConfig }

export interface OMChatPaneModel {
  readonly hasOpened: boolean;
  readonly binding: StudioChatBinding;
  readonly voice: ReturnType<typeof useDockDraft>['voice'];
  readonly state: ChatState;
  readonly busy: boolean;
  readonly folderLimit: boolean;
  readonly pane: ChatPaneProps & Required<Pick<ChatPaneProps, 'transport' | 'composerHandle' | 'initialMessages'>>;
  readonly composerCapabilities: ComposerCapabilityProjection;
  readonly refreshAddons: () => void;
  readonly reply: ReturnType<typeof useDockReplyPreferences>;
  readonly behavior: ReturnType<typeof useDockBehavior>;
  readonly chooseAnother: (event: MouseEvent<HTMLButtonElement>) => void;
  readonly panelRef: RefObject<HTMLElement | null>;
  readonly fab: ReturnType<typeof useDockFab>;
  readonly watch: ReturnType<typeof useWatchControls>;
  readonly keyDown: (event: KeyboardEvent<HTMLElement>) => void;
  readonly keysCapture: (event: KeyboardEvent<HTMLElement>) => void;
  readonly click: (event: MouseEvent<HTMLElement>) => void;
  readonly history: ReturnType<typeof useOMChatHistory>;
  readonly runtime: ReturnType<typeof useOMChatRuntime>;
  readonly registry: ExtEventRendererRegistry;
  readonly keys: ReturnType<typeof useDockDialogs>['keys'];
  readonly settings: ReturnType<typeof useDockDialogs>['settings'];
  readonly display: ReturnType<typeof useChatDisplay>;
  readonly screens: ReturnType<typeof useDrawnScreens>;
  readonly screensLoading: boolean;
  readonly secureText: string; readonly navigationText: string; readonly modeText: string; readonly statusNotice: string; readonly attachmentNotice: string;
}

const imageTypes = ['image/png', 'image/jpeg', 'image/webp'];
const attachmentAccept = [...imageTypes, '.pdf', '.csv', '.tsv', '.xls', '.xlsx', '.docx', '.pptx', '.txt', '.md', '.markdown', '.json', '.zip'].join(',');
/** Keep the composer mounted after first use so closing the dock preserves draft and queue state.
 * Effects use the existing owner API and cancel stale reads on unmount.
 * @complexity O(messages + add-ons), bounded by the session and one <=100 add-on page.
 */
export function useOMChatPane(required: OMChatPaneProps & { providers?: ChartProviderRegistry; chartsLoading?: boolean }): OMChatPaneModel {
  const t = useT();
  const currentText = useRef(t);
  useLayoutEffect(() => { currentText.current = t; }, [t]);
  const sendGate = useRef({ blocked: false, notice: '' });
  const state = usePortSnapshot(required.session);
  const panelRef = useRef<HTMLElement>(null), wasOpen = useRef(false);
  const [opened, setOpened] = useState(required.open);
  const draft = useDockDraft({ ...required, state, panelRef });
  const screens = useDrawnScreens({ fullPage: required.fullPage, storage: required.storage, config: required.screens,
    insert: ({ text }) => draft.handle.current?.insertText(text) });
  const fab = useDockFab({ panelRef, open: required.open, storage: required.storage, onToggle: draft.toggle });
  const tokenPaste = useTokenPaste({ session: required.session, panelRef });
  // Jini passes the same upload refs to startRun. A queue move retains those refs until acceptance.
  const quota = useMemo(() => ({ count: 0, images: 0, refs: new WeakSet<ChatAttachment>() }),
    [required.session, state.transcriptVersion]);
  useLayoutEffect(() => required.session.bindConversationPane({ canSwitch: () => required.open && quota.count === 0 && !draft.hasInput() }),
    [required.session, required.open, quota, draft.hasInput]);
  const [overLimit, setOverLimit] = useState<{ quota: typeof quota; message: string } | null>(null);
  const releaseAttachments = useCallback(({ attachments }: { attachments: readonly ChatAttachment[] | undefined }) => {
    for (const attachment of attachments ?? []) {
      if (!quota.refs.delete(attachment)) continue;
      quota.count--;
      quota.images -= Number(attachment.kind === 'image');
    }
  }, [quota]);
  const [folderLimit, setFolderLimit] = useState(false);
  const { composerCapabilities, refreshAddons, resolveName } = useDockAddons(required);
  const renderedMessages = useRef<StudioChatBinding['renderedMessages']['current']>([]);
  const binding: StudioChatBinding = {
    session: required.session, renderedMessages, setFolderLimit, resolveName, draftStorage: required.available ? required.runtime.draftStorage : undefined, workspace: required.workspace, sample: required.sample, screenSend: screens.send,
    reserveDraftFiles: required.api.attachments ? ({ attachments }) => {
      quota.count += attachments.length;
      quota.images += attachments.filter(file => file.kind === 'image').length;
      for (const attachment of attachments) quota.refs.add(attachment);
    } : undefined,
    releaseQueuedAttachments(input) {
      releaseAttachments(input);
      setOverLimit(null);
    },
  };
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
      if (!result.ok) return Response.json({ error: attachmentUploadError({ file: init.body, error: result.error, t: currentText.current }) }, { status: 400 });
      const ref = chatAttachmentSchema.safeParse(result.value);
      return ref.success ? Response.json({ attachment: ref.data }) : new Response(null, { status: 502 });
    };
    return { cleanupAttempted, upload: createDaemonAttachmentUploader({ baseUrl: '', fetch }, {
      maxAttachmentBytesFor: ({ name }) => ({ document: chatDocumentMaxBytes, media: chatImageMaxBytes, zip: addonPackageMaxBytes })[chatUploadKind({ name })],
      maxAttachmentCount: chatMaxAttachments, maxBatchBytes: chatMaxAttachmentBytes, concurrency: 1,
    }) };
  }, [attachmentApi]);
  const transport = useMemo<NonNullable<ChatPaneProps['transport']>>(() => {
    const localized = localizedChatTransport({ transport: required.session.transport, t: (key, vars) => currentText.current(key, vars) });
    return screenTransport({ engine: screens.engine, transport: {
      ...localized,
      async startRun(input, handlers) {
        if (required.session.getSnapshot().transcriptVersion !== state.transcriptVersion) throw new Error('A reply is still running.');
        if (sendGate.current.blocked) throw new Error(sendGate.current.notice);
        const receipt = await localized.startRun(input, handlers);
        releaseAttachments({ attachments: input.attachments });
        return receipt;
      },
    } });
  }, [required.session, state.transcriptVersion, releaseAttachments, screens.engine]);
  const upload: NonNullable<ChatPaneProps['uploadAttachments']> = async (files, options) => {
    if (!uploader) return [];
    setOverLimit(null);
    validateAttachmentFiles({ files, t });
    const count = files.length;
    const images = files.filter(file => chatUploadKind({ name: file.name }) === 'media').length;
    const message = quota.count + count > chatMaxAttachments ? 'Attach at most 200 files.'
      : quota.images + images > chatMaxImages ? 'Attach at most 100 images.' : null;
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
      if (!uploader.cleanupAttempted.has(batchId)) await attachmentApi?.rollback?.({ batchId }).catch(() => /* Preserve the upload error if rollback also fails. */ undefined);
      throw error;
    } finally {
      signal.removeEventListener('abort', release);
      uploader.cleanupAttempted.delete(batchId);
    }
  };
  const setupOpener = useRef<HTMLButtonElement | null>(null);
  const chooseAnother = (event: MouseEvent<HTMLButtonElement>) => {
    panelRef.current?.querySelector<HTMLElement>('.jini-runtime-trigger')?.click();
    setupOpener.current = event.currentTarget;
  };
  const previewReplay = useRef(false);
  const [previewError, setPreviewError] = useState('');
  // Jini's composer has no host removal callback. Queued messages use the pane's cancellation action.
  const click = (event: MouseEvent<HTMLElement>): void => {
    const target = event.target as Element;
    if (target.closest('.jini-runtime-trigger')) setupOpener.current = null;
    const chip = target.closest('[data-testid="composer-attachment-tray"] .jini-attachment-remove')?.closest<HTMLElement>('[data-attachment-kind]');
    if (chip) {
      quota.count--;
      quota.images -= Number(chip.dataset.attachmentKind === 'image');
      setOverLimit(null);
    }
    // A restored Jini chip has no in-memory File. Use the saved message's scoped document ID.
    openSentAttachment({ event, messages: state.messages, media: required.api.media, replay: previewReplay, onError: ({ message }) => setPreviewError(message) });
    tokenPaste.click(event);
  };
  const reply = useDockReplyPreferences(required);
  const { keys, settings } = useDockDialogs({ open: required.open, panelRef, setupRequest: required.setupRequest });
  useRefreshAfterKeys({ keysOpen: keys.open, session: required.session, sample: required.sample });
  const watch = useWatchControls(required);
  const display = useChatDisplay({ storage: required.storage, store: required.display });
  const registry = useDockRegistry({ ...required, resolveName });
  useEffect(() => {
    if (required.open) {
      setOpened(true);
      const panel = panelRef.current;
      if (panel && !panel.contains(panel.ownerDocument.activeElement)) panel.focus();
    }
    if (wasOpen.current && !required.open) {
      if (required.session.getSnapshot().settings?.settings.chatBehavior?.stopOnClose === true) draft.handle.current?.stopRun();
      fab.ref.current?.focus();
    }
    wasOpen.current = required.open;
  }, [required.open, required.session, draft.handle, fab.ref]);
  const running = ['starting', 'running', 'cancelling'].includes(state.status);
  const busy = state.settingsPending || running;
  const runtime = useOMChatRuntime({ ...required, state, busy: running, resolveName });
  const behavior = useDockBehavior({ session: required.session, state, sample: required.sample });
  useLayoutEffect(() => { sendGate.current = { blocked: !runtime.ready && !runtime.checking, notice: runtime.notice }; }, [runtime.ready, runtime.checking, runtime.notice]);
  const history = useOMChatHistory({ state, session: required.session, busy, open: required.open, loading: required.available && !required.sample });
  const keyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (!event.currentTarget.contains(event.target as Node)) return;
    // A modal dialog closes itself on Escape; the key must not close the dock behind it.
    if ((event.target as Element).closest('dialog, [role="dialog"]')) return;
    const historyTrigger = event.currentTarget.querySelector<HTMLButtonElement>('.jini-conv-trigger[aria-expanded="true"]');
    // Jini closes the history menu with its document key handler.
    if (historyTrigger) { historyTrigger.focus(); return; }
    const settingsTrigger = event.currentTarget.querySelector<HTMLButtonElement>('.jini-assistant-dock-icon-button[aria-expanded="true"]');
    // Jini handles Escape inside its portal. The expanded trigger only handles arrow keys.
    if (settingsTrigger) { settingsTrigger.click(); return; }
    if (event.currentTarget.querySelector('.jini-runtime-dropup, .jini-composer-discovery-menu, .jini-composer-slash-menu')) return;
    if (!required.fullPage) { event.stopPropagation(); draft.toggle(); }
  };
  function keysCapture(event: KeyboardEvent<HTMLElement>) {
    const opener = setupOpener.current;
    if (opener && event.key === 'Escape' && (event.target as Element).closest('.jini-runtime-popover')) {
      setupOpener.current = null;
      // The picker restores its own trigger on Escape. Follow that handoff only when Set up AI opened it.
      const trigger = panelRef.current?.querySelector('.jini-runtime-trigger');
      required.runtime.timers.schedule({ delayMs: 0, callback: () => {
        if (opener.ownerDocument.activeElement === trigger) opener.focus();
      } });
    }
    skipUnavailableSettings(event);
    if (!event.defaultPrevented) tokenPaste.keyDown(event);
  }
  const saved = useSavedScreens({ saved: savedMessages({ state, sample: required.sample }, { t }) });
  const pane = {
    transport, initialMessages: saved.messages,
    initialDraft: draft.text, composerHandle: draft.handle,
    executionMode: runtime.executionMode, apiModeAvailable: runtime.apiModeAvailable, onExecutionModeChange: runtime.changeMode,
    byokRuntime: runtime.byokRuntime, onByokModelChange: runtime.byokChange, onRescanAgents: runtime.rescan, scanningAgents: runtime.scanning, daemonOnline: runtime.daemonOnline,
    onByokReasoningChange: running ? undefined : runtime.changeEffort,
    agents: runtime.agents, selection: runtime.selection, onSelectionChange: runtime.change,
    // Typing never waits for CLI discovery or a selection save; the server still checks each send.
    // The owner never locks the composer for runtime state; sending is refused with the reason instead.
    disabled: !required.available,
    ...(required.api.attachments && !required.sample ? {
      uploadAttachments: upload,
      attachmentAccept,
    } : {}),
  } satisfies ChatPaneProps;
  return { hasOpened: opened, behavior, binding, voice: draft.voice, folderLimit, keys, keysCapture, screens, screensLoading: saved.loading, state, busy, pane, runtime, panelRef, watch, fab, keyDown, click, history, registry, settings, display, composerCapabilities, refreshAddons, reply,
    chooseAnother,
    attachmentNotice: overLimit?.quota === quota ? t(overLimit.message) : previewError,
    secureText: t(state.secureNotice ?? '', state.secureNoticeVars), navigationText: navigationText({ state, t }), statusNotice: localizeChatRunNotice({ message: statusNotice({ state }), t }), modeText: state.notice === 'Assistant selection could not be saved.' ? t(state.notice) : runtime.notice };
}

/** Keep Jini's attachment error and retry state, with an actionable message for a rejected PDF. */
function attachmentUploadError({ file, error, t }: { file: File; error: AppError; t: I18nContextValue['t'] }): AppError {
  if (error.code !== 'invalid_input' || !/\.pdf$/i.test(file.name)) return error;
  // Keep the server's real cause after the friendly lead; the lead alone hides why the PDF failed.
  return { ...error, message: [t('This PDF could not be read. Choose a readable PDF and try again.'), error.message].filter(Boolean).join(' ') };
}

/** Check every file before the first POST. Server byte inspection remains authoritative. */
function validateAttachmentFiles(required: { files: File[]; t: I18nContextValue['t'] }): void {
  const { t } = required;
  required.files.forEach(file => {
    const kind = chatUploadKind({ name: file.name });
    if (kind === 'media' && !imageTypes.includes(file.type)) throw new Error(t('Attach a PNG, JPEG, WebP, PDF, CSV, TXT, Markdown or JSON file.'));
    if (!chatAttachmentSchema.shape.name.safeParse(file.name).success || !file.size) throw new Error(t('Each attachment needs a valid name and at least one byte.'));
    if (kind === 'document' && file.size > chatDocumentMaxBytes) throw new Error(t('Each document must be 100 MiB or smaller.'));
    if (kind === 'zip' && file.size > addonPackageMaxBytes) throw new Error(t('Choose a folder or ZIP up to 32 MiB and 4096 files.'));
    if (kind === 'media' && file.size > chatImageMaxBytes) throw new Error(t('Each image must be 25 MiB or smaller.'));
  });
}

/** Share the existing chart host, including its table fallback, across every surface. */
export function usePluginOMChatPane(required: OMChatPaneProps & { charts: NonNullable<OMChatPaneProps['charts']> }): OMChatPaneModel {
  const snapshot = useStudioChartProviders(required.charts);
  return useOMChatPane({ ...required, providers: snapshot.providers, chartsLoading: snapshot.loading });
}

/** The toggle in the top bar stays in normal flow, so it has no saved position and no drag. */
export const fixedFabPosition = () => ({ style: { right: 0, bottom: 0 }, onPointerDown() {}, consumeDragFlag: () => false, isDragging: false });

/** Jini's toggle always sets a hover title that repeats its aria-label. Closed, the icon says enough; open, it is
 * a bare X beside page controls, so the title stays to say it closes the assistant. */
export function useQuietTitle(input: { slot: HTMLElement | null | undefined }): void {
  useEffect(() => {
    const { slot } = input;
    if (!slot) return;
    const strip = (): void => { slot.querySelector('button[title][aria-expanded="false"]')?.removeAttribute('title'); };
    strip();
    const observer = new MutationObserver(strip);
    observer.observe(slot, { attributes: true, attributeFilter: ['title'], childList: true, subtree: true });
    return () => observer.disconnect();
  }, [input.slot]);
}
