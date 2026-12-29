import { createContext, useContext, useEffect } from 'react';

/** Parts of the current page still loading their code. A route is not open until there are none. */
export function createPendingParts() {
  let count = 0;
  const listeners = new Set<() => void>();
  function change({ by }: { by: number }) {
    count += by;
    for (const listener of listeners) listener();
  }
  return {
    size: () => count,
    add() { change({ by: 1 }); return () => change({ by: -1 }); },
    subscribe({ listener }: { listener: () => void }) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

export type PendingParts = ReturnType<typeof createPendingParts>;
export const PendingPartsContext = createContext<PendingParts | null>(null);

/** Held by a loading placeholder for as long as it is on screen. */
export function usePendingPart(): void {
  const parts = useContext(PendingPartsContext);
  useEffect(() => parts?.add(), [parts]);
}
