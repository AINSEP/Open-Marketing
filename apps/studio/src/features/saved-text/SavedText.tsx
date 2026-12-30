import { useT } from '@jini-ai/ui';
import { LoadFailureNotice } from '@jini-ai/ui/panel-kit';
import { Button } from '@jini-ai/ui-kit/react';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import type { savedText } from './model.js';
import { useCopySavedText, useSavedText } from './saved-text.hooks.js';

export function SavedText({ api, runtime }: { api: StudioApiPort; runtime: StudioRuntime }) {
  const t = useT();
  const view = useSavedText({ api, runtime });
  return <section className="canvas-card" data-shell-surface="card" aria-label={t('Saved text')} aria-busy={view.state === 'loading'}>
    <div className="canvas-card-body">
      <Button variant="secondary" onPress={view.refresh} disabled={view.state === 'loading'}>{t('Refresh')}</Button>
      {view.state === 'loading' && <p role="status">{t('Loading…')}</p>}
      {view.state === 'failed' && <LoadFailureNotice retryLabel={t('Try again')} retryingLabel={t('Trying again…')}
        message={t('Saved text unavailable.')} onRetry={view.retry} />}
      {view.page?.items.length === 0 && <p>{t('No saved text yet.')}</p>}
      {view.page?.items.map(renderSavedText)}
      {view.page?.cursor && <Button variant="secondary" onPress={view.next}>{t('Next page')}</Button>}
    </div>
  </section>;
}

function renderSavedText(row: ReturnType<typeof savedText.parse>) {
  return <SavedTextRow key={row.id} row={row} />;
}

function SavedTextRow({ row }: { row: ReturnType<typeof savedText.parse> }) {
  const t = useT();
  const { status, copy } = useCopySavedText({ text: row.text });
  return <article className="canvas-card-body">
    <h3>{row.title}</h3>
    <p>{row.text}</p>
    <Button variant="secondary" onPress={copy}>{t('Copy')}</Button>
    {status === 'copied' && <p role="status">{t('Copied.')}</p>}
    {status === 'failed' && <p role="alert">{t('Could not copy text.')}</p>}
  </article>;
}
