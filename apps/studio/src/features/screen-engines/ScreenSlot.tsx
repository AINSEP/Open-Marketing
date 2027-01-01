import { useT } from '@jini-ai/ui';
import { useScreenRuntime } from './loader.hooks.js';

/** A reply's screen slot. The view that fills it arrives with the screen code. */
export function ScreenSlot(props: { events: readonly unknown[]; streaming: boolean }) {
  const t = useT();
  const { runtime, failed } = useScreenRuntime({ needed: true });
  if (runtime) return <runtime.ScreenSlotView {...props} />;
  return failed ? <p role="note">{t('This screen could not be drawn.')}</p> : <p role="status">{t('Drawing the screen…')}</p>;
}
