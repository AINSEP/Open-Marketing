import { Button, IconButton } from '@jini-ai/ui-kit/react';
import { RemixIcon, useT } from '@jini-ai/ui';
import { aiMissing, usePlaygroundCanvas, usePlaygroundStarter } from './Playground.hooks.js';
import type { AssistantSettingsStatus } from '@open-marketing/contracts';

/** Freeform assistant canvas: the drawn surfaces live on a board, with page-level actions above it.
 * While the board is empty its one starter drafts a chart request; the toolbar returns once something is drawn. */
export function Playground({ settings, onOpenAssistant, onPrompt }: { settings?: AssistantSettingsStatus | null; onOpenAssistant: () => void; onPrompt: (input: { text: string }) => void }) {
  const t = useT();
  const canvas = usePlaygroundCanvas();
  const askForChart = usePlaygroundStarter({ onPrompt });
  return <section className="playground-canvas" aria-label={t('Playground canvas')}>
    <div className="playground-toolbar">
      <IconButton variant="ghost" className="om-icon-button" label={t('Clear canvas')} onClick={canvas.clear}><RemixIcon name="eraser-line" size={18} /></IconButton>
      <IconButton variant="ghost" className="om-icon-button" label={t('Ask the assistant')} onClick={onOpenAssistant}><RemixIcon name="chat-ai-line" size={18} /></IconButton>
    </div>
    <div className="playground-board">
      <div className="playground-render-target" ref={canvas.register} data-agent-private />
      <div className="playground-empty-state">
        <p>{t('Ask the assistant to draw a chart or table. It will appear here.')}</p>
        <Button onPress={askForChart}>{t('Ask for a chart')}</Button>
        {aiMissing({ settings }) && <p>{t('No AI connected.')} <a href="#workspaces?setup=ai">{t('Set up AI')}</a></p>}
      </div>
    </div>
  </section>;
}
