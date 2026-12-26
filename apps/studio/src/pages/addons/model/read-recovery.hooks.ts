import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { StudioRuntime } from '../../../shared/api/index.js';

export interface AddonReadConnection {
  online?: boolean;
  quietReconnectVersion?: number;
}

/** Retry a failed read once after recovery. A quick reconnect has no visible offline state. */
export function useRetryRecoveredRead({ online, quietReconnectVersion, busy, failed, retry }: AddonReadConnection & {
  busy: boolean; failed: boolean; retry(): void;
}) {
  const previous = useRef({ online, quietReconnectVersion });
  useEffect(() => {
    // Keep the reconnect pending until any read or mutation in flight has settled.
    if (online && busy) return;
    const recovered = online && (previous.current.online === false || previous.current.quietReconnectVersion !== quietReconnectVersion);
    previous.current = { online, quietReconnectVersion };
    if (recovered && failed) retry();
  }, [online, quietReconnectVersion, busy, failed, retry]);
}

/** A list can be read while an add-on is still starting. While one says it failed, read the list again by itself,
 * waiting 1 s and then twice as long each time, up to 32 s. */
export function useRereadFailedCatalog({ runtime, failed, idle, reread }: {
  runtime: Pick<StudioRuntime, 'timers'>; failed: boolean; idle: boolean; reread(): Promise<void>;
}) {
  const [attempt, setAttempt] = useState(0);
  const read = useEffectEvent(reread);
  // Reset while rendering, so the next failure starts again at 1 s.
  if (!failed && attempt > 0) setAttempt(0);
  useEffect(() => {
    if (!failed || !idle) return;
    // A read that fails leaves the rows as they are and counts as one more attempt.
    const settled = (): void => setAttempt(count => count + 1);
    const handle = runtime.timers.schedule({ delayMs: 1000 * 2 ** Math.min(attempt, 5), callback: () => { void read().then(settled, settled); } });
    return () => runtime.timers.cancel({ handle });
  }, [failed, idle, attempt, runtime]);
}
