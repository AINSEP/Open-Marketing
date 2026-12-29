import { useT } from '@jini-ai/ui';
import type { AppError } from '@open-marketing/contracts';
import { usePluginProblemLog } from './PluginProblem.hooks.js';
import { LoadFailureNotice } from '@jini-ai/ui/panel-kit';
import './plugin-problem.css';

/** A plugin page that did not open: one plain sentence, "Try again" and, when the plugin is off, where to turn it on.
 * The page never shows the error code or the server's own text. */
export function PluginProblem({ className, title, error, off, onRetry }: {
  className: string; title: string; error: AppError; off?: boolean; onRetry: () => void;
}) {
  const t = useT();
  usePluginProblemLog({ error });
  return <section className={'settings-card plugin-problem ' + className} data-shell-surface="card" role="note">
    <LoadFailureNotice retryLabel={t('Try again')} retryingLabel={t('Trying again…')} message={title} onRetry={onRetry} />
    {off && <a href="#/addons/agent-plugins">{t('Open Agent Plugins')}</a>}
  </section>;
}
