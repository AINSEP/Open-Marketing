import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ComponentProps, RefObject } from 'react';
import { SETTINGS_DIALOG_DICTIONARIES, useI18n, useT, type I18nContextValue } from '@jini-ai/ui';
import { useChatSettingsDialog, useFabPosition } from '@jini-ai/chat/react';
import { FAB_EDGE_MARGIN } from '@jini-ai/admin/shell/components/ChatFab/ChatFab.hooks';
import { useTaxonomyRowMenu } from '@jini-ai/admin/screens/taxonomy/TaxonomyRowMenu.hooks';
import type { ChatFab } from '@jini-ai/admin/shell/components/ChatFab/ChatFab';
import type { UseSubagentsIndicatorSettings } from '@jini-ai/admin/shell/components/AssistantDock/SubagentsIndicator';
import { createChatI18nAdapter, t as translateDock } from '@jini-ai/admin/shell/components/AssistantDock/assistant-dock-i18n';
import { watchPreferenceSchema } from '@open-marketing/contracts';
import type { DockSettingsMenuSection } from '@jini-ai/admin/shell/components/AssistantDock/dock-header-rules';
import { useWatchState, type WatchMode } from '../../features/chat-run/index.js';
import type { ChatDisplayStorage } from '../../shared/ui/chat-display.js';

type Fab = ComponentProps<typeof ChatFab>;
const storageKey = 'om.chat-fab.v1';
const sizePx = 56;

export function dockText({ key, t, locale }: I18nContextValue & { key: string }) {
  const localized = t(key);
  return localized === key ? translateDock({ key, locale, hostDictionary: {} }) : localized;
}

/** Keep Studio's product copy and use Jini's dictionaries for package-owned chat controls. */
export function useDockChatI18n() {
  const { locale, t } = useI18n();
  return useMemo(() => {
    const chat = createChatI18nAdapter({ locale, hostDictionary: {}, settingsDialogKeys: [], settingsDialogDictionaries: SETTINGS_DIALOG_DICTIONARIES });
    const translate: I18nContextValue['t'] = (key, vars) => {
      const localized = t(key, vars);
      return t(key) === key ? chat.t(key, vars) : localized;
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

/** Studio's catalog already resolved whether the current local runtime offers subagents. */
export function useDockSubagents({ available }: { available: boolean }): UseSubagentsIndicatorSettings {
  return () => ({ tooltipKey: available ? 'This chat can use subagents' : null });
}

/** Keep Escape menu-first even when focus is on the expanded gear trigger. */
export const useDockGearMenu: typeof useTaxonomyRowMenu = input => {
  const menu = useTaxonomyRowMenu(input);
  const onTriggerKeyDown: typeof menu.onTriggerKeyDown = event => {
    if (menu.open && event.key === 'Escape') {
      event.preventDefault();
      menu.onTriggerClick();
      return;
    }
    menu.onTriggerKeyDown(event);
  };
  return { ...menu, onTriggerKeyDown };
};

/** Only one modal owns focus at a time. Return from Keys to its launcher in Settings. */
export function useDockDialogs({ open, panelRef }: { open: boolean; panelRef: RefObject<HTMLElement | null> }) {
  const dialog = useChatSettingsDialog({});
  const [keysOpen, setKeysOpen] = useState(false);
  const restore = useRef(false);
  const restoreGear = useRef(false);
  const keyButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (open) return;
    restore.current = false;
    restoreGear.current = false;
    setKeysOpen(false);
    dialog.close();
  }, [open, dialog.close]);
  useEffect(() => {
    if (dialog.open && restore.current) {
      restore.current = false;
      keyButton.current?.focus();
    }
    if (!dialog.open && restoreGear.current) {
      restoreGear.current = false;
      panelRef.current?.querySelector<HTMLButtonElement>('.jini-assistant-dock-icon-button')?.focus();
    }
  }, [dialog.open, panelRef]);
  const showSettings = () => dialog.show({});
  const closeSettings = () => {
    restoreGear.current = true;
    dialog.close();
  };
  const showKeys = () => { dialog.close(); setKeysOpen(true); };
  const closeKeys = () => { restore.current = true; setKeysOpen(false); showSettings(); };
  return { settings: { ...dialog, show: showSettings, close: closeSettings },
    keys: { open: keysOpen, ref: keyButton, show: showKeys, close: closeKeys, leave: () => setKeysOpen(false) } };
}

export function useWatchControls({ watch }: { watch?: WatchMode }) {
  const t = useT();
  const snapshot = useWatchState({ watch });
  const labels = { auto: t('Auto'), watch: t('Prefer watch'), background: t('Prefer background') };
  const section: DockSettingsMenuSection | undefined = watch && {
    key: 'work-mode', label: t('Assistant work mode'),
    items: watchPreferenceSchema.options.map(value => ({
      key: value, label: labels[value], role: 'menuitemradio', checked: snapshot.preference === value,
      onSelect: () => watch.preference({ value }),
    })),
  };
  return { status: snapshot.status, destination: snapshot.destination, section, resume: watch?.resume, background: watch?.background };
}
