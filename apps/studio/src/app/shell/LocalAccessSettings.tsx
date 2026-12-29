import { useT } from '@jini-ai/ui';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { useLocalAccessSettings } from './LocalAccessSettings.hooks.js';
import { LoadFailureNotice } from '@jini-ai/ui/panel-kit';

export function LocalAccessSettings(props: { api: StudioApiPort; runtime: StudioRuntime }) {
  const t = useT();
  const settings = useLocalAccessSettings(props);
  const disabled = settings.busy || settings.mode === undefined;
  return <section className="settings-card" data-shell-surface="card" aria-labelledby="local-access-title" aria-busy={settings.busy} data-agent-private>
    <h2 id="local-access-title">{t('Local access')}</h2>
    {settings.unavailable ? (settings.retry ? <LoadFailureNotice retryLabel={t('Try again')} retryingLabel={t('Trying again…')} message={t('Local access unavailable')} retrying={settings.reading} onRetry={settings.retry} /> : <p role="alert" className="error-notice">{t('Local access unavailable')}</p>) : <>
      <div className="local-access-options" role="group" aria-labelledby="local-access-title">
        <label><input type="radio" name="local-access" checked={settings.mode === 'open'} disabled={disabled} onChange={settings.open} />
          {t('Open: apps on this computer can use Open Marketing')}</label>
        <label><input type="radio" name="local-access" checked={settings.mode === 'locked'} disabled={disabled} onChange={settings.lock} />
          {t('Locked: only this window and tools you give the token to')}</label>
      </div>
      {settings.mode === 'locked' && !settings.token && <button type="button" disabled={disabled} onClick={settings.lock}>{t('Show tool token')}</button>}
      {settings.mode === 'locked' && settings.token && <label className="local-access-token">{t('Token to paste into your other tool')}
        <input readOnly type="text" autoComplete="off" spellCheck={false} value={settings.token} /></label>}
      {settings.failed && <p role="status">{t('Local access unavailable')}</p>}
    </>}
  </section>;
}
