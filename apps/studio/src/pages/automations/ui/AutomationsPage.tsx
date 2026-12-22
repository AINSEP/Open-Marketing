import { useT } from '@jini-ai/ui';
import { useAutomationsPage, type AutomationsPageProps } from '../model/automations.hooks.js';
import { RetryButton } from '../../../shared/ui/RetryButton.js';
import './automations.css';

/** The Scheduler agent plugin's own page. Its text is the plugin's and is English only. */
export function AutomationsPage(props: AutomationsPageProps) {
  const t = useT();
  const page = useAutomationsPage(props);
  return <div className="om-automations" aria-busy={page.view.kind === 'loading'}>
    {page.view.kind === 'loading' && <p role="status">{t('Opening automations…')}</p>}
    {page.view.kind === 'failed' && <section className="settings-card om-automations__problem" role="note">
      <p>{t('Automations could not open.')}</p>
      <p><code>{page.view.error.code}</code> {page.view.error.message}</p>
      <RetryButton onRetry={page.retry} />
      <a href="#/addons/agent-plugins">{t('Open Agent Plugins')}</a>
    </section>}
    <div ref={page.container} className="om-automations__plugin" hidden={page.view.kind === 'failed'} />
  </div>;
}
