import { useT } from '@jini-ai/ui';
import { useAutomationsPage, type AutomationsPageProps } from '../model/automations.hooks.js';
import { PluginProblem } from '../../../shared/ui/PluginProblem.js';
import './automations.css';

/** The Scheduler agent plugin's own page. Its text is the plugin's and is English only. */
export function AutomationsPage(props: AutomationsPageProps) {
  const t = useT();
  const page = useAutomationsPage(props);
  return <div className="om-automations" aria-busy={page.view.kind === 'loading'}>
    {page.view.kind === 'loading' && <p role="status">{t('Opening automations…')}</p>}
    {page.view.kind === 'failed' && <PluginProblem className="om-automations__problem" title={t('Automations could not open.')}
      error={page.view.error} off onRetry={page.retry} />}
    <div ref={page.container} className="om-automations__plugin" hidden={page.view.kind === 'failed'} />
  </div>;
}
