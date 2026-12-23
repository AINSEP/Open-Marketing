import { useEffect } from 'react';
import { useT } from '@jini-ai/ui';
import type { AppError } from '@open-marketing/contracts';
import { RetryButton } from './RetryButton.js';
import './plugin-problem.css';

/** A plugin page that did not open: one plain sentence, "Try again" and, when the plugin is off, where to turn it on.
 * The error code and server text go to the log, never to the screen. */
export function PluginProblem({ className, title, error, off, onRetry }: {
  className: string; title: string; error: AppError; off?: boolean; onRetry: () => void;
}) {
  const t = useT();
  useEffect(() => { console.warn('A plugin page did not open.', error.code, error.message); }, [error]);
  return <section className={'settings-card plugin-problem ' + className} role="note">
    <p>{title}</p>
    {off && <a href="#/addons/agent-plugins">{t('Open Agent Plugins')}</a>}
    <RetryButton onRetry={onRetry} />
  </section>;
}
