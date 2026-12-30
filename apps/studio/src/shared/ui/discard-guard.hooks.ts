import { useEffect, useRef, useState } from 'react';
import { currentRoute, goToRoute } from './route-location.js';

interface DiscardGuard {
  readonly dirty: boolean;
  readonly busy: boolean;
  /** The page with the unsaved work, and where Back goes when the new address is empty. */
  readonly here: string;
  readonly fallback: string;
  close(): void;
  /** Asked when a route changes, for work saved since the last render. */
  stillDirty?(): boolean;
  /** Also ask for a link to this page, and click it again after discarding, when the link itself closes the work. */
  readonly askSamePage?: boolean;
}

const unsaved = () => true;

/** Guard in-app navigation with one discard dialog. The Jini dirty guard owns browser unload. */
export function useDiscardGuard({ dirty, busy, here, fallback, close, stillDirty = unsaved, askSamePage = false }: DiscardGuard) {
  const [destination, setDestination] = useState<string | null>(null);
  const confirmedHash = useRef<string | null>(null);
  const clicked = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!dirty) return;
    confirmedHash.current = null;
    function linked(event: MouseEvent) {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLElement>('a[href^="#"]') : null;
      const href = link?.getAttribute('href');
      if (!href || (href === here && !askSamePage) || !stillDirty()) return;
      event.preventDefault();
      event.stopPropagation();
      if (busy) return;
      clicked.current = askSamePage ? link : null;
      setDestination(href);
    }
    function changed(event: HashChangeEvent) {
      const next = currentRoute();
      if (next === here || next === confirmedHash.current || !stillDirty()) return;
      goToRoute({ route: here }, { replace: true });
      event.stopImmediatePropagation();
      if (busy) return;
      clicked.current = null;
      setDestination(next || fallback);
    }
    window.addEventListener('hashchange', changed, true);
    document.addEventListener('click', linked, true);
    return () => {
      document.removeEventListener('click', linked, true);
      window.removeEventListener('hashchange', changed, true);
    };
  }, [busy, dirty, here, fallback, stillDirty, askSamePage]);

  function cancel() { if (dirty) setDestination(''); else close(); }
  function keep() { setDestination(null); }
  function confirm() {
    close();
    keep();
    if (clicked.current) { clicked.current.click(); clicked.current = null; return; }
    if (destination) { confirmedHash.current = destination; goToRoute({ route: destination }); }
  }
  return { open: destination !== null, cancel, keep, confirm };
}
