import { useState } from 'react';

/** The element the assistant toggle portals into; null until the top bar has mounted. Its setter is the slot's ref. */
export function useToggleSlot() {
  const [element, ref] = useState<HTMLElement | null>(null);
  return { element, ref };
}
