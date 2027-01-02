import { createPortal } from 'react-dom';
import { useT } from '@jini-ai/ui';
import { ScreenBoundary, screenFallback, screenWords, useScreenSlot } from './ScreenSlot.hooks.js';

/** One drawn screen of a reply, inside it or on the board: the engine's drawing, or a plain sentence saying why not. */
export function ScreenSlotView(props: { events: readonly unknown[]; streaming: boolean }) {
  const t = useT();
  const slot = useScreenSlot(props);
  const { surface, engine } = slot;
  if (slot.notice) return <p role="note" data-om-screen={slot.notice}>{t(screenWords[slot.notice])}</p>;
  const drawing = <div data-om-screen="drawn" data-agent-private>
    {slot.errorCode && <p role="alert">{t(screenWords[slot.errorCode])}</p>}
    {!engine || !surface ? <p role="status">{t(screenWords.loading)}</p>
      : <ScreenBoundary resetKey={slot.screen.source} onCrash={slot.report} fallback={screenFallback({ text: t(screenWords.crashed) })}>
        <engine.Screen source={slot.screen.source} streaming={slot.streaming} host={surface.host} onAction={surface.onAction} onError={slot.report} />
      </ScreenBoundary>}
  </div>;
  if (!surface?.board) return drawing;
  // The same frame and close button as a drawn card, so the board's own clear action removes it too.
  return slot.removed ? null : createPortal(<div className="playground-drawn-surface om-board-screen">
    <button type="button" className="playground-drawn-surface-dismiss" aria-label={t('Remove from canvas')} onClick={slot.remove}>x</button>
    {drawing}
  </div>, surface.board);
}
