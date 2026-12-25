import { useT } from '@jini-ai/ui';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { useUsageSharingSettings } from './UsageSharingSettings.hooks.js';
import { LoadFailureNotice } from '@jini-ai/ui/panel-kit';

export function UsageSharingSettings(props: { api: StudioApiPort; runtime: StudioRuntime }) {
  const t = useT();
  const settings = useUsageSharingSettings(props);
  return <section className="settings-card" aria-labelledby="usage-sharing-title" aria-busy={settings.busy}>
    <h2 id="usage-sharing-title">{t('Usage sharing')}</h2>
    {settings.unavailable ? (settings.retry ? <LoadFailureNotice retryLabel={t('Try again')} retryingLabel={t('Trying again…')} message={t('Usage sharing could not be loaded')} retrying={settings.reading} onRetry={settings.retry} />
      : <p role="alert" className="error-notice">{t('Usage sharing could not be loaded')}</p>) : <>
      <label><input type="checkbox" checked={settings.enabled === true} disabled={settings.busy || settings.enabled === undefined} onChange={settings.toggle} />
        {t('Share anonymous usage')}</label>
      <p>{t('Counts which screens and actions you use, never what you type or who you are. Nothing is sent until you connect an analytics add-on.')}</p>
      {settings.failed && <p role="status">{t('Not saved. Try again.')}</p>}
    </>}
  </section>;
}
