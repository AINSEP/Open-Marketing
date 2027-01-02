import { useEffect, useState } from 'react';
import { loadScreenRuntime, screenRuntime } from './loader.js';

/** Loads the screen code once `needed`. `loading` ends when it arrives or cannot be fetched. */
export function useScreenRuntime({ needed }: { needed: boolean }) {
  const [settled, setSettled] = useState(false);
  const runtime = screenRuntime();
  useEffect(() => {
    if (!needed || runtime) return;
    let active = true;
    void loadScreenRuntime().then(() => { if (active) setSettled(true); });
    return () => { active = false; };
  }, [needed, runtime]);
  return { runtime, loading: needed && !runtime && !settled };
}
