import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ComponentProps, KeyboardEvent, RefObject } from 'react';
import { SETTINGS_DIALOG_DICTIONARIES, useI18n, type I18nContextValue } from '@jini-ai/ui';
import { useChatSettingsDialog, useFabPosition } from '@jini-ai/chat/react';
import { FAB_EDGE_MARGIN } from '@jini-ai/admin/shell/components/ChatFab/ChatFab.hooks';
import type { ChatFab } from '@jini-ai/admin/shell/components/ChatFab/ChatFab';
import { createChatI18nAdapter, t as translateDock } from '@jini-ai/admin/shell/components/AssistantDock/assistant-dock-i18n';
import { watchPreferenceSchema } from '@open-marketing/contracts';
import type { DockSettingsMenuSection } from '@jini-ai/admin/shell/components/AssistantDock/dock-header-rules';
import { useWatchState, type ChatSession, type ChatState, type WatchMode } from '../../features/chat-run/index.js';
import type { ChatDisplayStorage } from '../../shared/ui/chat-display.js';

type Fab = ComponentProps<typeof ChatFab>;
const storageKey = 'om.chat-fab.v1';
const sizePx = 56;

export function dockText({ key, t, locale }: Pick<I18nContextValue, 'locale' | 't'> & { key: string }) {
  const localized = t(key);
  return localized === key ? translateDock({ key, locale, hostDictionary: {} }) : localized;
}

export function translateAssistantLabel({ key, locale }: { key: string; locale: string }) {
  return translateDock({ key, locale, hostDictionary: {} });
}

/** The header asks for its labels by key; give it Studio's words before Jini's. */
export function useAssistantLabels(): typeof translateAssistantLabel {
  const { t } = useI18n();
  return useMemo(() => label => dockText({ ...label, t }), [t]);
}

// The shared notice assumes that picking sets a readable filesystem root. Studio sends references only.
const chatProductCopy: Record<string, string> = {
  'Delete "{title}"? This cannot be undone.': 'Move "{title}" to Trash?',
  'Folder referenced for the assistant: {path}. No filesystem access was granted.': 'Folder added to the message: {path}.',
  'Folders referenced for the assistant: {paths}. No filesystem access was granted.': 'Folders added to the message: {paths}.',
  'Folders added to the message: {paths}. Active file root: {path}.': 'Folders added to the message: {paths}.',
  'The assistant can now read {path}, replacing the previous folder.': 'Folder added to the message: {path}.',
  'The assistant can now read {path}.': 'Folder added to the message: {path}.',
  'Stop AI chat when you exit chat assistant': 'Stop the AI when I close the chat',
  Retried: 'Resolved',
};

/** Keep Studio's product copy and use Jini's dictionaries for package-owned chat controls. */
export function useDockChatI18n() {
  const { locale, t } = useI18n();
  return useMemo(() => {
    const chat = createChatI18nAdapter({ locale, hostDictionary: {}, settingsDialogKeys: [], settingsDialogDictionaries: SETTINGS_DIALOG_DICTIONARIES });
    const translate: I18nContextValue['t'] = (key, vars) => {
      const label = Object.hasOwn(chatProductCopy, key) ? chatProductCopy[key] : key;
      const localized = t(label, vars);
      return t(label) === label ? chat.t(label, vars) : localized;
    };
    return { locale, t: translate };
  }, [t, locale]);
}

/** Feed Jini old pixel offsets as viewport fractions on the first read. */
function legacyPosition({ raw, viewport }: { raw: string | null; viewport: Window }): string | null {
  if (!raw || raw.length > 128) return null;
  const stored = JSON.parse(raw);
  if (!Number.isFinite(stored?.x) || !Number.isFinite(stored?.y)) return raw;
  const width = Math.max(1, viewport.innerWidth), height = Math.max(1, viewport.innerHeight);
  return JSON.stringify({ rightFraction: Math.min(1, Math.max(0, (width - stored.x - sizePx) / width)),
    bottomFraction: Math.min(1, Math.max(0, (height - stored.y - sizePx) / height)) });
}

/** Own only the browser ports and the dock's clearance. Jini owns drag, clamping and persistence. */
export function useDockFab({ panelRef, open, storage, onToggle }: {
  panelRef: RefObject<HTMLElement | null>; open: boolean; storage: ChatDisplayStorage; onToggle(): void;
}) {
  const i18n = useI18n();
  const ref = useRef<HTMLButtonElement>(null);
  const [clearance, setClearance] = useState(0);
  useLayoutEffect(() => { ref.current?.setAttribute('aria-controls', 'om-chat'); }, []);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const viewport = panel?.ownerDocument.defaultView;
    if (!open || !panel || !viewport) return;
    const measure = () => setClearance(viewport.innerWidth > 900 && panel.getBoundingClientRect().right >= viewport.innerWidth - 1 ? panel.offsetWidth : 0);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : undefined;
    measure();
    observer?.observe(panel);
    viewport.addEventListener('resize', measure);
    return () => { observer?.disconnect(); viewport.removeEventListener('resize', measure); };
  }, [open, panelRef]);
  const useFab: NonNullable<Fab['useFab']> = options => {
    const pointerEvents = panelRef.current?.ownerDocument ?? document;
    const viewport = pointerEvents.defaultView ?? window;
    const drag = useFabPosition({ ...options, pointerEvents, viewport, edgeMargin: FAB_EDGE_MARGIN, sizePx, dragThresholdPx: 5,
      storage: { getItem: key => legacyPosition({ raw: storage?.getItem(key) ?? null, viewport }), setItem: (key, value) => storage?.setItem(key, value) } });
    useLayoutEffect(() => {
      try {
        const raw = storage?.getItem(storageKey) ?? null;
        const position = legacyPosition({ raw, viewport });
        if (position && position !== raw) storage?.setItem(storageKey, position);
      } catch { /* The mounted FAB can still use its in-memory position. */ }
    }, [storage, viewport]);
    const onPointerDown: typeof drag.onPointerDown = event => {
      if (typeof event.currentTarget.setPointerCapture === 'function') drag.onPointerDown(event);
    };
    return { ...drag, onPointerDown };
  };
  return { open, onToggle, ref, useFab, positionStorageKey: storageKey, avoidBottomPx: 0, avoidRightPx: clearance,
    agentHandle: 'chat-dock-toggle', label: i18n.locale === 'en' ? 'assistant' : i18n.t('Assistant'), locale: i18n.locale } satisfies Fab;
}

/** Only one modal owns focus at a time. Return to Settings only when it launched Keys. */
export function useDockDialogs({ open, panelRef, setupRequest }: { open: boolean; panelRef: RefObject<HTMLElement | null>; setupRequest?: number }) {
  const dialog = useChatSettingsDialog({});
  const [keysSource, setKeysSource] = useState<'dashboard' | 'header' | null>(null);
  const restore = useRef(false);
  const restoreGear = useRef(false);
  const keyButton = useRef<HTMLButtonElement>(null);
  const seenSetup = useRef(0);
  useEffect(() => {
    if (!open || !setupRequest || seenSetup.current === setupRequest) return;
    seenSetup.current = setupRequest;
    dialog.close();
    setKeysSource('dashboard');
  }, [open, setupRequest, dialog.close]);
  useEffect(() => {
    if (open) return;
    restore.current = false;
    restoreGear.current = false;
    setKeysSource(null);
    dialog.close();
  }, [open, dialog.close]);
  useEffect(() => {
    if (!dialog.open && restoreGear.current) {
      restoreGear.current = false;
      panelRef.current?.querySelector<HTMLButtonElement>('.jini-assistant-dock-icon-button')?.focus();
    }
  }, [dialog.open, panelRef]);
  useEffect(() => {
    if (keysSource || !restore.current) return;
    restore.current = false;
    keyButton.current?.focus();
  }, [keysSource]);
  const showSettings = () => dialog.show({});
  const closeSettings = () => {
    restoreGear.current = true;
    dialog.close();
  };
  const showKeys = () => { dialog.close(); setKeysSource('header'); };
  const closeKeys = () => {
    restore.current = keysSource === 'header';
    setKeysSource(null);
  };
  return { settings: { ...dialog, show: showSettings, close: closeSettings },
    keys: { open: keysSource !== null, ref: keyButton, show: showKeys, close: closeKeys, leave: () => setKeysSource(null) } };
}

export function useRefreshAfterKeys({ keysOpen, session, sample }: { session: ChatSession; sample: boolean; keysOpen: boolean }) {
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !keysOpen && !sample) void session.refreshRuntime();
    wasOpen.current = keysOpen;
  }, [keysOpen, session, sample]);
}

export function waitingForApproval({ state }: { state: ChatState }): boolean {
  return state.status === 'running' && state.cards.some(card => !card.decision);
}

/** A run failure already sits on its reply in the transcript. */
export function statusNotice(required: { state: ChatState }): string {
  const { status, notice, transcriptNotice, cancellationNotice } = required.state;
  if (cancellationNotice) return cancellationNotice;
  if (waitingForApproval(required)) return 'Waiting for your approval';
  if (status === 'running' && required.state.waitingForProgress) return 'No new progress yet. You can wait or stop this response. Check Activity before trying again.';
  if (notice === 'The assistant could not switch chats. Your current chat is still open.') return notice;
  if (notice === 'Conversation could not be safely loaded.') return 'Chat history could not be loaded.';
  return status === 'unavailable' && (notice !== transcriptNotice || required.state.unconfirmedMessage) ? notice : '';
}

export function navigationText(required: { state: ChatState; t: I18nContextValue['t'] }): string {
  const { t } = required;
  const result = required.state.navigation;
  if (!result) return '';
  if (result.status === 'completed') return t('Opened {target} in this browser.', { target: result.target });
  if (result.status === 'failed') return t('Navigation failed: {reason}', { reason: t(result.error.message) });
  return t('Navigation pending browser acknowledgement.');
}

export function useWatchControls({ watch }: { watch?: WatchMode }) {
  const i18n = useI18n();
  const { t } = i18n;
  const snapshot = useWatchState({ watch });
  const labels = { auto: dockText({ ...i18n, key: 'Auto' }), watch: t('Prefer watch'), background: t('Prefer background') };
  const section: DockSettingsMenuSection | undefined = watch && {
    key: 'work-mode', label: t('Assistant work mode'),
    items: watchPreferenceSchema.options.map(value => ({
      key: value, label: labels[value], role: 'menuitemradio', checked: snapshot.preference === value,
      onSelect: () => watch.preference({ value }),
    })),
  };
  return { status: snapshot.status, destination: snapshot.destination, section, resume: watch?.resume, background: watch?.background };
}

/** Keep Jini's arrow navigation continuous past its unavailable agent-plugin section. */
export function skipUnavailableSettings(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  const menu = (event.target as Element).closest('.jini-dock-settings-menu');
  const rows = Array.from(menu?.querySelectorAll<HTMLElement>('button[role=menuitem], button[role=menuitemcheckbox], input[role=menuitemradio]:checked') ?? []);
  const step = event.key === 'ArrowDown' ? 1 : -1;
  const index = rows.indexOf(event.target as HTMLElement);
  if (index < 0 || !rows[index + step]?.closest('[aria-labelledby="dock-settings-agent-plugins"]')) return;
  event.preventDefault();
  event.stopPropagation();
  rows[index + 2 * step]?.focus();
}
