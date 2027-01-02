import { Component, createElement, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { ScreenEngine, ScreenEngineEntry, ScreenError } from './contract.js';
import { ScreenSurfaceContext } from './context.js';
import { foldScreen } from './events.js';
import { screenEngines } from './registry.js';

type Loaded = { entry: ScreenEngineEntry; engine: ScreenEngine | null } | null;

function useEngine({ entry }: { entry: ScreenEngineEntry | null }) {
  const [loaded, setLoaded] = useState<Loaded>(null);
  useEffect(() => {
    if (!entry) return;
    let active = true;
    void entry.load().then(
      engine => { if (active) setLoaded({ entry, engine }); },
      (error: unknown) => {
        console.warn('The drawing engine did not load.', error);
        if (active) setLoaded({ entry, engine: null });
      });
    return () => { active = false; };
  }, [entry]);
  return loaded?.entry === entry ? loaded : null;
}

export const screenWords = {
  off: 'This reply has a drawn screen. Open the full chat page and turn on drawn screens to see it.',
  unavailable: 'This screen needs a drawing engine that is not available.',
  loading: 'Drawing the screen…',
  invalid: 'This screen could not be drawn.',
  cut_off: 'This screen was cut off before it finished.',
  crashed: 'This screen stopped working.',
} as const;

export function useScreenSlot({ events, streaming }: { events: readonly unknown[]; streaming: boolean }) {
  const surface = useContext(ScreenSurfaceContext);
  const screen = foldScreen({ events });
  const entry = surface?.enabled ? (surface.engines ?? screenEngines).find(screen.engine) : null;
  const loaded = useEngine({ entry });
  const [error, setError] = useState<ScreenError | null>(null);
  const [removed, setRemoved] = useState(false);
  const remove = useCallback(() => setRemoved(true), []);
  const report = useCallback(({ error: next }: { error: ScreenError | null }) => {
    setError(previous => previous?.code === next?.code && previous?.detail === next?.detail ? previous : next);
  }, []);
  const running = streaming && !screen.closed;
  const notice = slotNotice({ enabled: !!surface?.enabled, known: !!entry, failed: loaded?.engine === null });
  return { surface, screen, engine: loaded?.engine ?? null, streaming: running, report, notice, removed, remove,
    errorCode: screenErrorCode({ error, running, closed: screen.closed }) };
}

function slotNotice({ enabled, known, failed }: { enabled: boolean; known: boolean; failed: boolean }): keyof typeof screenWords | null {
  if (!enabled) return 'off';
  return known && !failed ? null : 'unavailable';
}

/** A fence that never closed is a cut-off reply, whatever the engine made of the part it got. */
function screenErrorCode({ error, running, closed }: { error: ScreenError | null; running: boolean; closed: boolean }) {
  if (running) return null;
  if (!closed) return 'cut_off' as const;
  return error?.code ?? null;
}

interface BoundaryProps { resetKey: string; onCrash(required: { error: ScreenError }): void; children: ReactNode; fallback: ReactNode }
/** A broken drawing shows a sentence, never an empty area or a broken chat. */
export class ScreenBoundary extends Component<BoundaryProps, { failed: string | null }> {
  override state: { failed: string | null } = { failed: null };
  override componentDidCatch(cause: Error): void {
    this.props.onCrash({ error: { code: 'crashed', detail: cause.message } });
    this.setState({ failed: this.props.resetKey });
  }
  static getDerivedStateFromError() { return { failed: '' }; }
  override render() {
    const { failed } = this.state;
    return failed === null || (failed !== '' && failed !== this.props.resetKey) ? this.props.children : this.props.fallback;
  }
}

export function screenFallback({ text }: { text: string }): ReactNode { return createElement('p', { role: 'alert' }, text); }
