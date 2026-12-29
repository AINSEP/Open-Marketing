import { useT } from '@jini-ai/ui';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { useUsageSharingSettings } from './UsageSharingSettings.hooks.js';
import { LoadFailureNotice } from '@jini-ai/ui/panel-kit';

export function UsageSharingSettings(props: { api: StudioApiPort; runtime: StudioRuntime }) {
  const t = useT();
  const settings = useUsageSharingSettings(props);
  return <section className="settings-card" data-shell-surface="card" aria-labelledby="usage-sharing-title" aria-busy={settings.busy}>
    <h2 id="usage-sharing-title">{t('Usage data')}</h2>
    {settings.unavailable ? (settings.retry ? <LoadFailureNotice retryLabel={t('Try again')} retryingLabel={t('Trying again…')} message={t('Usage setting could not be loaded')} retrying={settings.reading} onRetry={settings.retry} />
      : <p role="alert" className="error-notice">{t('Usage setting could not be loaded')}</p>) : <>
      <label><input type="checkbox" checked={settings.enabled === true} disabled={settings.busy || settings.enabled === undefined} onChange={settings.toggle} />
        {t('Record anonymous usage')}</label>
      <p>{t('Counts actions such as opening a screen. Never your text, names or contacts. Sent only to an analytics service you connect.')}</p>
      {settings.failed && <p role="status">{t('Not saved. Try again.')}</p>}
    </>}
  </section>;
}
