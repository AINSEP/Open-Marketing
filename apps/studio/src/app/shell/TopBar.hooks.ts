import { useCallback, useEffect, useRef, useState } from 'react';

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

/** Cmd/Ctrl+Shift+K opens the same dialog as the top-bar button. */
export function useApiKeysEntry({ doc = document, refresh }: { doc?: Document; refresh?(): Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const show = useCallback(() => setOpen(true), []);
  const close = useCallback(() => { setOpen(false); void refresh?.(); }, [refresh]);
  useEffect(() => {
    const shortcut = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.repeat || event.altKey || !event.shiftKey || !(event.metaKey || event.ctrlKey)) return;
      if (event.key.toLowerCase() !== 'k' || doc.querySelector('dialog[open]')) return;
      event.preventDefault();
      show();
    };
    doc.addEventListener('keydown', shortcut);
    return () => doc.removeEventListener('keydown', shortcut);
  }, [doc, show]);
  return { open, show, close };
}
