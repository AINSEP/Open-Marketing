import { useEffect, useRef, useState } from 'react';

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
