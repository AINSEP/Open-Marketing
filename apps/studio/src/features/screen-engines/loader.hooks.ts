import { useEffect, useState } from 'react';
import { loadScreenRuntime, screenRuntime, type ScreenRuntime } from './loader.js';

/** Loads the screen code once `needed`, and renders again when it arrives or cannot be fetched. */
export function useScreenRuntime({ needed }: { needed: boolean }) {
  const [result, setResult] = useState<ScreenRuntime | null>();
  const runtime = screenRuntime();
  useEffect(() => {
    if (!needed || runtime) return;
    let active = true;
    void loadScreenRuntime().then(next => { if (active) setResult(next); });
    return () => { active = false; };
  }, [needed, runtime]);
  const failed = !runtime && result === null;
  return { runtime, failed, loading: needed && !runtime && !failed };
}
