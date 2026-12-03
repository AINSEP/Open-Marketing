import { vi } from 'vitest';
import { createStudioPageDriver } from '../../src/features/chat-run/index.js';
import type { StudioRuntime } from '../../src/shared/api/index.js';

export function screenDriver({ root, runtime }: { root: Element; runtime: StudioRuntime }) {
  const scroll = vi.fn();
  const page = createStudioPageDriver({ dom: { root, pages: {} }, browser: { reducedMotion: () => true, scroll, timers: runtime.timers,
    highlightClass: 'fixture-point', fadeAnimationName: 'fixture-fade', cleanupFallbackMs: 100 },
    runtime, currentRun: () => ({ runId: 'screen-test', expiresAt: Infinity }), localWriteHandles: new Set() });
  return { ...page, scroll };
}
