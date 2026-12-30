import type { StudioRuntime } from '../shared/api/index.js';

/** The server ends every page connection after a few minutes and the page reconnects at once. */
const routineReconnectMs = 2000;

/** Decides what a lost or restored connection means for the page. A routine reconnect that missed no
 * change shows nothing and reloads nothing, so an open document or calendar stays as it is.
 */
export function createFrontendConnection(required: { timers: Pick<StudioRuntime['timers'], 'schedule' | 'cancel'>;
  changed(input: { online: boolean; reload: boolean; reconnected: boolean }): void;
  quietReconnect?(): void }) {
  let online: boolean | undefined;
  let offlineTimer: { handle: unknown } | undefined;

  function keepWaiting(): void {
    if (offlineTimer) required.timers.cancel(offlineTimer);
    offlineTimer = undefined;
  }
  function goOffline(): void {
    offlineTimer = undefined;
    online = false;
    required.changed({ online, reload: false, reconnected: false });
  }
  function lost(): void {
    if (online === false || offlineTimer) return;
    if (online === undefined) { goOffline(); return; }
    offlineTimer = { handle: required.timers.schedule({ delayMs: routineReconnectMs, callback: goOffline }) };
  }
  function restored({ missed }: { missed: boolean }): void {
    const reconnected = online !== undefined;
    const unnoticed = online === true;
    const wasWaiting = offlineTimer !== undefined;
    keepWaiting();
    online = true;
    if (unnoticed && !missed) {
      // The banner never changed, but a read started before recovery can still fail.
      if (wasWaiting) required.quietReconnect?.();
      return;
    }
    required.changed({ online, reload: missed, reconnected });
  }
  return {
    report(input: { online: boolean; missed?: boolean }): void {
      if (input.online) restored({ missed: input.missed !== false });
      else lost();
    },
    isOnline: () => online,
    dispose: keepWaiting,
  };
}
