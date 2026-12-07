import { useCallback, useState } from 'react';

/** The element the assistant toggle portals into; null until the top bar has mounted. */
export function useToggleSlot() {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const ref = useCallback((node: HTMLElement | null) => setElement(node), []);
  return { element, ref };
}
