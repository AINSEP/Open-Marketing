import { screenRuntime } from './loader.js';

/** A reply's screen slot. Only the screen code puts a slot in a reply, so that code is here by the time one renders. */
export function ScreenSlot(props: { events: readonly unknown[]; streaming: boolean }) {
  const runtime = screenRuntime();
  return runtime && <runtime.ScreenSlotView {...props} />;
}
