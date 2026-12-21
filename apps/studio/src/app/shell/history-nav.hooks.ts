import { studioBrowserNavigation } from '../../shared/navigation/browser-route.js';
import { useCallback, useEffect, useRef, useState } from 'react';

export interface HistoryNav { readonly canBack: boolean; readonly canForward: boolean; readonly back: () => void; readonly forward: () => void }
interface HistoryPosition { readonly index: number; readonly end: number }

function markEntry({ host, index }: { host: Window; index: number }): void {
  host.history.replaceState({ ...host.history.state, omStudioHistoryIndex: index }, '');
}

/** True for Cmd+[ / Ctrl+[ (back) and Cmd+] / Ctrl+] (forward). Returns null for every other key press. */
export function historyShortcut(required: { event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'defaultPrevented'> }): 'back' | 'forward' | null {
  const { event } = required;
  if (event.defaultPrevented || event.altKey || event.shiftKey || !(event.metaKey || event.ctrlKey)) return null;
  if (event.key === '[') return 'back';
  return event.key === ']' ? 'forward' : null;
}

/** Back and Forward over the window's own route history. Moving through history never reloads, so chat state stays mounted. */
export function useHistoryNav(required: { host?: Window | null; doc?: Document | null }): HistoryNav {
  const host = required.host ?? (typeof window === 'undefined' ? null : window);
  const [position, setPosition] = useState<HistoryPosition>({ index: 0, end: 0 });
  useEffect(() => {
    if (!host) return undefined;
    let current: HistoryPosition = { index: 0, end: 0 };
    markEntry({ host, index: current.index });
    const listener = (): void => {
      const index: unknown = host.history.state?.omStudioHistoryIndex;
      if (typeof index === 'number') {
        current = { ...current, index };
      } else {
        const next = current.index + 1;
        markEntry({ host, index: next });
        current = { index: next, end: next };
      }
      setPosition(current);
    };
    return studioBrowserNavigation({ host }).listen({ listener });
  }, [host]);
  const back = useCallback((): void => { host?.history.back(); }, [host]);
  const forward = useCallback((): void => { host?.history.forward(); }, [host]);
  const latest = useRef({ back, forward });
  latest.current = { back, forward };
  const doc = required.doc ?? (typeof document === 'undefined' ? null : document);
  useEffect(() => {
    if (!doc) return undefined;
    const listener = (event: KeyboardEvent): void => {
      const action = historyShortcut({ event });
      if (!action) return;
      event.preventDefault();
      latest.current[action]();
    };
    doc.addEventListener('keydown', listener);
    return () => doc.removeEventListener('keydown', listener);
  }, [doc]);
  return { canBack: position.index > 0, canForward: position.index < position.end, back, forward };
}
