/** Fetches ./runtime.js when a message is first sent or a saved screen is first shown, never at start-up. */
export type ScreenRuntime = typeof import('./runtime.js');

let loaded: ScreenRuntime | null = null;
let pending: Promise<ScreenRuntime | null> | undefined;

/** The code if it has arrived, else null. */
export function screenRuntime(): ScreenRuntime | null { return loaded; }

/** null when it could not be fetched; the next call tries again. */
export function loadScreenRuntime(): Promise<ScreenRuntime | null> {
  return pending ??= import('./runtime.js').then(
    runtime => (loaded = runtime),
    (error: unknown) => {
      pending = undefined;
      console.warn('The drawn-screen code did not load.', error);
      return null;
    });
}
