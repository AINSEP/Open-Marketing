/** The person's own choice. Off unless they turned it on: this is a trial. */
export const drawnScreensKey = 'om.drawn-screens.v1';
type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem'>;

export function readDrawnScreens({ storage }: { storage?: PreferenceStorage | null }): boolean {
  try { return storage?.getItem(drawnScreensKey) === 'on'; }
  // Blocked storage cannot be read; off is right because drawn screens are opt-in.
  catch { return false; }
}

export function saveDrawnScreens({ storage, on }: { storage?: PreferenceStorage | null; on: boolean }): void {
  try { storage?.setItem(drawnScreensKey, on ? 'on' : 'off'); }
  // Blocked storage cannot keep the choice; the open page still honors it.
  catch { return; }
}
