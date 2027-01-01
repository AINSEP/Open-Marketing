import { useCallback, useEffect, useRef, useState } from 'react';
import { currentRoute, routePosition, routePushedEvent, routeReplacedEvent } from '../../shared/ui/route-location.js';

export interface HistoryNav { readonly canBack: boolean; readonly canForward: boolean; readonly back: () => void; readonly forward: () => void }
type HistoryHost = Pick<Window, 'history' | 'location' | 'addEventListener' | 'removeEventListener'>;
interface Trail { readonly entries: readonly string[]; readonly index: number }

// Adjacent visits can share an address. Replacing a tab keeps the same position.
function entry(host: HistoryHost): string {
  return routePosition(host) + ':' + currentRoute({ host });
}

/** Next trail after the hash moved: one step back or forward along the trail, otherwise a new page that drops the forward entries. */
export function advanceTrail(required: { trail: Trail; hash: string }): Trail {
  const { entries, index } = required.trail;
  if (entries[index] === required.hash) return required.trail;
  if (index > 0 && entries[index - 1] === required.hash) return { entries, index: index - 1 };
  if (entries[index + 1] === required.hash) return { entries, index: index + 1 };
  return { entries: [...entries.slice(0, index + 1), required.hash], index: index + 1 };
}

/** True for Cmd+[ / Ctrl+[ (back) and Cmd+] / Ctrl+] (forward). Returns null for every other key press. */
export function historyShortcut(required: { event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'defaultPrevented'> }): 'back' | 'forward' | null {
  const { event } = required;
  if (event.defaultPrevented || event.altKey || event.shiftKey || !(event.metaKey || event.ctrlKey)) return null;
  if (event.key === '[') return 'back';
  return event.key === ']' ? 'forward' : null;
}

/** Back and Forward over the window's own hash history. Moving through history never reloads, so chat state stays mounted. */
export function useHistoryNav(required: { host?: HistoryHost | null; doc?: Document | null }): HistoryNav {
  const host = required.host ?? (typeof window === 'undefined' ? null : window);
  const [trail, setTrail] = useState<Trail>(() => ({ entries: [host ? entry(host) : ''], index: 0 }));
  useEffect(() => {
    if (!host) return undefined;
    const listener = (): void => setTrail(previous => advanceTrail({ trail: previous, hash: entry(host) }));
    const pushed = (): void => {
      const next = entry(host);
      setTrail(({ entries, index }) => ({ entries: [...entries.slice(0, index + 1), next], index: index + 1 }));
    };
    const replaced = (): void => setTrail(previous => ({ ...previous, entries: previous.entries.with(previous.index, entry(host)) }));
    host.addEventListener('hashchange', listener);
    host.addEventListener('popstate', listener);
    host.addEventListener(routePushedEvent, pushed);
    host.addEventListener(routeReplacedEvent, replaced);
    return () => {
      host.removeEventListener('hashchange', listener);
      host.removeEventListener('popstate', listener);
      host.removeEventListener(routePushedEvent, pushed);
      host.removeEventListener(routeReplacedEvent, replaced);
    };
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
  return { canBack: trail.index > 0, canForward: trail.index < trail.entries.length - 1, back, forward };
}
