import type { ToastTone } from '@jini-ai/ui';
import { useEffect, useRef, useState } from 'react';

const TOAST_TONES: Readonly<Record<string, ToastTone>> = { unavailable: 'error', loading: 'loading' };

/** The element the assistant toggle portals into; null until the top bar has mounted. Its setter is the slot's ref. */
export function useToggleSlot() {
  const [element, ref] = useState<HTMLElement | null>(null);
  return { element, ref };
}

/** Disclosure state for the settings menu; Escape and a press outside close it. */
export function useMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const outside = (event: PointerEvent) => { if (!ref.current?.contains(event.target as Node) && !(event.target as Element).closest?.('dialog')) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', outside); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [open]);
  return { open, ref, toggle: () => setOpen(value => !value), close: () => setOpen(false) };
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
    goToSettings: () => { menu.close(); required.openSettings(); },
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
