/** The engines this build can draw with. Each loads its code only when first asked for. */
import type { ScreenEngine, ScreenEngineEntry, ScreenEngineRef } from './contract.js';

export interface ScreenEngineRegistry {
  /** The engine new screens are drawn with. */
  readonly current: ScreenEngineEntry;
  /** null when this build cannot draw that saved screen. */
  find(ref: ScreenEngineRef): ScreenEngineEntry | null;
}

export function createScreenEngineRegistry({ entries }: { entries: readonly [ScreenEngineEntry, ...ScreenEngineEntry[]] }): ScreenEngineRegistry {
  const loaded = entries.map(entry => once({ entry }));
  return {
    current: loaded[0]!,
    find: ref => loaded.find(entry => entry.id === ref.id && entry.version === ref.version) ?? null,
  };
}

/** One load per engine; a failed load can be tried again. */
function once({ entry }: { entry: ScreenEngineEntry }): ScreenEngineEntry {
  let pending: Promise<ScreenEngine> | undefined;
  return { id: entry.id, version: entry.version, load: () => pending ??= entry.load().catch(error => { pending = undefined; throw error; }) };
}

export const openUiEntry: ScreenEngineEntry = {
  id: 'openui', version: '1',
  load: async () => (await import('./openui/engine.js')).openUiEngine,
};

export const screenEngines = createScreenEngineRegistry({ entries: [openUiEntry] });

/** null when it cannot be loaded, so the message still goes out as an ordinary text turn. */
export function currentEngine(): Promise<ScreenEngine | null> {
  return screenEngines.current.load().catch((error: unknown) => {
    console.warn('The drawing engine did not load.', error);
    return null;
  });
}
