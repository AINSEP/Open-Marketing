import { Button, Checkbox, Notice, Spinner } from '@jini-ai/ui-kit/react';
import { SecretInput } from '@jini-ai/ui/react-kit';
import { useT } from '@jini-ai/ui';
import { LoadFailureNotice } from '@jini-ai/ui/panel-kit';
import { useBudgetAlertSettings } from './budget-alert-settings.hooks.js';
import type { SettingsHost } from './forms-settings.hooks.js';

export function BudgetAlertSettings(props: SettingsHost) {
  const t = useT();
  const form = useBudgetAlertSettings(props);
  if (!props.api.budgetAlerts) return <p role="alert" className="error-notice">{t('Could not load budget alert settings.')}</p>;
  if (form.loadFailed) return <LoadFailureNotice retrying={form.reading} retryLabel={t('Try again')} retryingLabel={t('Trying again…')} message={t('Could not load budget alert settings.')} onRetry={form.retry} />;
  if (!form.settings) return <Spinner label={t('Loading budget alert settings…')} />;
  return <section className="settings-card budget-alerts" data-shell-surface="card" aria-label={t('Pause campaigns on budget alerts')}>
    <h2>{t('Budget alerts')}</h2>
    <Checkbox label={t('Pause campaigns on budget alerts')} checked={form.settings.pauseOnAlert} onCheckedChange={form.changeSwitch} />
    <p>{t('A campaign is paused only after it has spent past its budget: more than twice its daily budget today, or more than its total budget. If you turn it back on the same day, it stays on.')}</p>
    <div className="credential-field" data-agent-private="true">
      <label htmlFor="budget-alert-link">{t('Notification link')}</label>
      <SecretInput id="budget-alert-link" className="jini-input" label={t('Notification link')} value={form.link} onChange={form.changeLink}
        maxLength={2048} spellCheck={false} autoComplete="new-password" data-private="true" disabled={form.busy}
        toggleLabels={{ show: t('Show link'), hide: t('Hide link') }} />
      <span className="muted">{t('Get a message at a public HTTPS webhook when a campaign is paused.')}</span>
    </div>
    <Button onPress={form.saveLink} disabled={!form.canSave}>{t('Save link')}</Button>
    {form.settings.linkConfigured && <>
      <p>{t('A link is saved.')}</p>
      <Button variant="secondary" onPress={form.removeLink} disabled={form.busy}>{t('Remove link')}</Button>
    </>}
    {form.error && <Notice tone="danger">{t(form.error)}</Notice>}
  </section>;
}
