import { isHeaderMenuDismissKey, isOutsideHeaderMenu, useHeaderActionsMenuDisclosure, type ToastTone } from '@jini-ai/ui';
import { nextTabListIndex } from '@jini-ai/ui/tab-strip';
import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';

const TOAST_TONES: Readonly<Record<string, ToastTone>> = { unavailable: 'error', loading: 'loading' };

/** The element the assistant toggle portals into; null until the top bar has mounted. Its setter is the slot's ref. */
export function useToggleSlot() {
  const [element, ref] = useState<HTMLElement | null>(null);
  return { element, ref };
}

const MENU_ITEMS = 'button[role="menuitem"], button[role="menuitemcheckbox"]';
const MENU_ARROW_KEYS: Readonly<Record<string, string>> = { ArrowDown: 'ArrowRight', ArrowUp: 'ArrowLeft' };

function moveMenuFocus(event: KeyboardEvent<HTMLDivElement>) {
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(MENU_ITEMS));
  const index = items.findIndex(item => item === event.target);
  const next = nextTabListIndex({ key: MENU_ARROW_KEYS[event.key] ?? event.key, index, count: items.length });
  if (index < 0 || next === undefined) return;
  event.preventDefault();
  items[next]?.focus();
}

/** Jini owns disclosure; the gear supplies focus handling for its mixed rows and native dialog. */
function useMenu() {
  const { open, toggle, close } = useHeaderActionsMenuDisclosure();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    ref.current?.querySelector<HTMLButtonElement>(MENU_ITEMS)?.focus();
    function outside(event: PointerEvent) {
      if (isOutsideHeaderMenu({ container: ref.current, target: event.target })) close();
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [close, open]);

  function closeAndFocusTrigger() {
    close();
    ref.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if ((event.target as Element).closest('dialog')) return;
    // Reverse tabbing lands on the trigger inside the same container, so blur alone cannot dismiss it.
    const backToTrigger = event.key === 'Tab' && event.shiftKey;
    if (!backToTrigger && !isHeaderMenuDismissKey(event.key)) return moveMenuFocus(event);
    event.preventDefault();
    closeAndFocusTrigger();
  }

  function onBlur(event: FocusEvent<HTMLDivElement>) {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close();
  }

  return { open, ref, toggle, closeAndFocusTrigger, onBlur, onKeyDown };
}

/** The slice of the appearance state the gear menu needs: the resolved scheme and the device preference setter. */
export interface SettingsMenuAppearance {
  readonly scheme: string;
  readonly change: (input: { value: string }) => void;
}

/** The gear menu: navigates to Settings and flips the stored light/dark preference (om.appearance.v1). */
export function useSettingsMenu(required: { openSettings: () => void; appearance: SettingsMenuAppearance }) {
  const menu = useMenu();
  const dark = required.appearance.scheme === 'dark';
  return {
    ...menu, dark,
    // When Settings is already open, navigation has no new heading to receive focus.
    goToSettings: () => { menu.closeAndFocusTrigger(); required.openSettings(); },
    toggleDark: () => required.appearance.change({ value: dark ? 'light' : 'dark' }),
  };
}

/** The connection toast shows while the server is not connected; its X hides it until the state changes again. */
export function useConnectionToast(required: { state: string }) {
  const [dismissed, setDismissed] = useState<string | null>(null);
  if (required.state === 'connected' && dismissed !== null) setDismissed(null);
  const tone: ToastTone = TOAST_TONES[required.state] ?? 'default';
  return { visible: required.state !== 'connected' && dismissed !== required.state, tone, dismiss: () => setDismissed(required.state) };
}
