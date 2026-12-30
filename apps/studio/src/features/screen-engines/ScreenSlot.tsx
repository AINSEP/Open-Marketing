import { useT } from '@jini-ai/ui';
import { ScreenBoundary, screenFallback, screenWords, useScreenSlot } from './ScreenSlot.hooks.js';

/** One drawn screen inside a reply: the engine's drawing, or a plain sentence saying why not. */
export function ScreenSlot(props: { events: readonly unknown[]; streaming: boolean }) {
  const t = useT();
  const slot = useScreenSlot(props);
  const { surface, engine } = slot;
  if (slot.notice) return <p role="note" data-om-screen={slot.notice}>{t(screenWords[slot.notice])}</p>;
  return <div data-om-screen="drawn" data-agent-private>
    {slot.errorCode && <p role="alert">{t(screenWords[slot.errorCode])}</p>}
    {!engine || !surface ? <p role="status">{t(screenWords.loading)}</p>
      : <ScreenBoundary resetKey={slot.screen.source} onCrash={slot.report} fallback={screenFallback({ text: t(screenWords.crashed) })}>
        <engine.Screen source={slot.screen.source} streaming={slot.streaming} host={surface.host} onAction={surface.onAction} onError={slot.report} />
      </ScreenBoundary>}
  </div>;
}
