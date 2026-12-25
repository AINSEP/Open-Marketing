import { useT } from '@jini-ai/ui';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { useUsageSharingSettings } from './UsageSharingSettings.hooks.js';
import { LoadFailure } from '../../shared/ui/LoadFailure.js';

export function UsageSharingSettings(props: { api: StudioApiPort; runtime: StudioRuntime }) {
  const t = useT();
  const settings = useUsageSharingSettings(props);
  return <section className="settings-card" aria-labelledby="usage-sharing-title" aria-busy={settings.busy}>
    <h2 id="usage-sharing-title">{t('Usage data')}</h2>
    {settings.unavailable ? <LoadFailure message={t('Usage setting could not be loaded')} onRetry={settings.retry} /> : <>
      <label><input type="checkbox" checked={settings.enabled === true} disabled={settings.busy || settings.enabled === undefined} onChange={settings.toggle} />
        {t('Record anonymous usage')}</label>
      <p>{t('Counts actions such as opening a screen. Never your text, names or contacts. Sent only to an analytics service you connect.')}</p>
      {settings.failed && <p role="status">{t('Not saved. Try again.')}</p>}
    </>}
  </section>;
}
