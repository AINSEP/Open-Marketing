/** The person's own choice. Off unless they turned it on: this is a trial. */
export const drawnScreensKey = 'om.drawn-screens.v1';
type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem'>;

export function readDrawnScreens({ storage }: { storage?: PreferenceStorage | null }): boolean {
  try { return storage?.getItem(drawnScreensKey) === 'on'; } catch {
    // Blocked storage cannot be read. Off is safe because drawn screens are opt-in.
    return false;
  }
}

export function saveDrawnScreens({ storage, on }: { storage?: PreferenceStorage | null; on: boolean }): void {
  try { storage?.setItem(drawnScreensKey, on ? 'on' : 'off'); } catch {
    // Blocked storage cannot keep the choice. That is safe because the open page still honors it.
  }
}
