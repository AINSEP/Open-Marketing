import { useT } from '@jini-ai/ui';
import type { ReactElement } from 'react';
import { studioAdminKit } from '../../../shared/ui/admin-kit.js';
import { useNewGeneration, type NewGenerationProps } from './NewGeneration.hooks.js';

const { Button, TextArea } = studioAdminKit.components;

/** Creative -> Generations hand control: the same server tool, review card and quote as chat. */
export function NewGeneration(props: NewGenerationProps): ReactElement {
  const t = useT();
  const view = useNewGeneration(props);
  // JINI gap: secretControlAttrs strips the handle this private control must retain.
  return <section className="settings-card new-generation" data-shell-surface="card" aria-label={t('New image')} data-agent-element="creative-new-image" data-agent-private="">
    <h2>{t('New image')}</h2>
    {props.sample && <p className="muted">{t('Connect to your workspace server to create images.')}</p>}
    <form onSubmit={view.submit}>
      <TextArea label={t('Describe the image')} rows={3} value={view.prompt} onValueChange={view.change} disabled={props.sample || view.busy} ref={view.field} />
      <div className="section-heading">
        <Button type="submit" variant="primary" pending={view.phase === 'working'} disabled={!view.canGenerate}>{t('Generate')}</Button>
        {view.cancel && <Button variant="secondary" onPress={view.cancel} disabled={view.busy}>{t('Cancel generation')}</Button>}
        {view.retry && <Button variant="secondary" onPress={view.retry} disabled={view.busy}>{t('Try again')}</Button>}
        {view.generationId && <Button variant="ghost" onPress={view.refresh} disabled={view.busy}>{t('Refresh status')}</Button>}
      </div>
    </form>
    {view.state && <p role="status">{t('Generation status: {status}', { status: t(view.state) })}</p>}
    {view.quote && <p>{t('Quote: {amount}', { amount: view.quote })}</p>}
    {view.message && <p role="alert">{view.message}</p>}
  </section>;
}
