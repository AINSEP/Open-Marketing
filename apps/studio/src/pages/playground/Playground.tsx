import { Button } from '@jini-ai/ui-kit/react';
import { useT } from '@jini-ai/ui';
import type { RefCallback } from 'react';
import { setPlaygroundRenderTarget } from '@jini-ai/admin/shell/lib/playground-render-target-bus';
import './playground.css';

/** The callback ref mirrors Tovu's attach/detach lifecycle. Only the dock draws into this node. */
const registerCanvas: RefCallback<HTMLDivElement> = node => {
  setPlaygroundRenderTarget({ node });
};

export function Playground({ onOpenAssistant }: { onOpenAssistant: () => void }) {
  const t = useT();
  return <section className="playground-canvas" aria-label={t('Playground canvas')}>
    <div className="playground-render-target" ref={registerCanvas} data-agent-private />
    <div className="playground-empty-state">
      <p>{t('Ask the assistant to draw a chart or table. It will appear here.')}</p>
      <Button onPress={onOpenAssistant}>{t('Open the assistant')}</Button>
    </div>
  </section>;
}
