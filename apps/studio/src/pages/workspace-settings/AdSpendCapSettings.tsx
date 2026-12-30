import { useT } from '@jini-ai/ui';
import { Button, Spinner, TextField } from '@jini-ai/ui-kit/react';
import { LoadFailureNotice } from '@jini-ai/ui/panel-kit';
import type { SettingsHost } from './forms-settings.hooks.js';
import { useAdSpendCap } from './ad-spend-cap.hooks.js';

export function AdSpendCapSettings(props: SettingsHost) {
  const t = useT();
  const cap = useAdSpendCap(props);
  return <section className="settings-card allowance-card" data-shell-surface="card" aria-label={t('Ad spend caps')}>
    <h2>{t('Ad spend caps')}</h2>
    {cap.loadFailed && <LoadFailureNotice retryLabel={t('Try again')} retryingLabel={t('Trying again…')} message={t('Could not load ad spend caps.')} retrying={cap.reading} onRetry={cap.reload} />}
    {cap.loading && <Spinner label={t('Loading ad spend caps…')} />}
    {cap.draft && <form onSubmit={cap.submit}>
      <TextField label={t('Currency')} value={cap.draft.currency} onValueChange={cap.currency} disabled={cap.waiting} />
      <TextField label={t('Daily limit')} value={cap.draft.daily} onValueChange={cap.daily} disabled={cap.waiting} />
      <TextField label={t('Weekly limit')} value={cap.draft.weekly} onValueChange={cap.weekly} disabled={cap.waiting} />
      <TextField label={t('Monthly limit')} value={cap.draft.monthly} onValueChange={cap.monthly} disabled={cap.waiting} />
      <p className="muted">{t('Leave the weekly limit blank for no weekly cap. Enter amounts using a decimal point.')}</p>
      <Button type="submit" pending={cap.waiting} disabled={!cap.canSave}>{t('Review ad spend caps')}</Button>
      <Button type="button" variant="secondary" onPress={cap.reload} disabled={cap.waiting}>{t('Refresh')}</Button>
    </form>}
    {cap.message && <p role="status">{t(cap.message)}</p>}
  </section>;
}
