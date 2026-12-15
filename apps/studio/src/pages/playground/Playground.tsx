import { Button } from '@jini-ai/ui-kit/react';
import { useT } from '@jini-ai/ui';
import { usePlaygroundCanvas } from './Playground.hooks.js';

/** Freeform assistant canvas: the drawn surfaces live on a board, with page-level actions above it. */
export function Playground({ onOpenAssistant }: { onOpenAssistant: () => void }) {
  const t = useT();
  const canvas = usePlaygroundCanvas();
  return <section className="playground-canvas" aria-label={t('Playground canvas')}>
    <div className="playground-toolbar">
      <button type="button" onClick={canvas.clear}>{t('Clear canvas')}</button>
      <button type="button" className="primary-button" onClick={onOpenAssistant}>{t('Ask the assistant')}</button>
    </div>
    <div className="playground-board">
      <div className="playground-render-target" ref={canvas.register} data-agent-private />
      <div className="playground-empty-state">
        <p>{t('Ask the assistant to draw a chart or table. It will appear here.')}</p>
        <Button onPress={onOpenAssistant}>{t('Open the assistant')}</Button>
      </div>
    </div>
  </section>;
}
