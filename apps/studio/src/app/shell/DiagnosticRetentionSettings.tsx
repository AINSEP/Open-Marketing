import { useT } from '@jini-ai/ui';
import type { DiagnosticRetentionView } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { useAgeSettings, useLocalStorageSettings } from './local-storage-settings.hooks.js';

type RetentionApi = NonNullable<StudioApiPort['diagnosticRetention']>;

export function DiagnosticRetentionSettings(props: { api: RetentionApi; runtime: StudioRuntime }) {
  const t = useT();
  const { view, busy, loadFailed, saveFailed, refresh, save } = useLocalStorageSettings(props);
  return <section className="settings-card" aria-labelledby="local-cleanup-title">
    <h2 id="local-cleanup-title">{t('Local cleanup')}</h2>
    <p>{t('Clears old logs, traces, temporary files, caches and crash dumps.')}</p>
    {view && <RetentionForm key={JSON.stringify([view.enabled, view.days, view.failureNotices, view.recordsEnabled, view.recordsDays])} view={view} busy={busy} save={save} />}
    {view?.recordsApproval === 'pending' && <p role="status">{t('Approve the first cleanup in Activity.')} <a href="/activity">{t('Activity')}</a></p>}
    {view?.recordsApproval === 'declined' && <p role="status">{t('Cleanup approval was declined. Turn internal cleanup off and back on to request approval again.')}</p>}
    {view?.traceRestartRequired && <p role="status">{t('Restart the app to apply the new trace policy.')}</p>}
    {loadFailed && <p role="alert">{t('Cleanup settings could not be loaded.')}</p>}
    {saveFailed && <p role="alert">{t('Not saved. Try again.')}</p>}
    <button type="button" disabled={busy} onClick={refresh}>{t('Refresh status')}</button>
  </section>;
}

function RetentionForm({ view, busy, save }: { view: DiagnosticRetentionView; busy: boolean; save: (input: Parameters<RetentionApi['write']>[0]) => Promise<void> }) {
  const t = useT();
  const form = useAgeSettings({ view, save });
  return <form onSubmit={form.submit}>
    <fieldset disabled={busy}>
      <label><input type="checkbox" checked={form.enabled} onChange={form.changeEnabled} />{t('Clear old local diagnostics automatically')}</label>
      <label>{t('Days to keep')}
        <input type="number" min={1} max={3650} step={1} required value={form.days} onChange={form.changeDays} /></label>
      <label><input type="checkbox" checked={form.failureNotices} onChange={form.changeFailureNotices} />{t('Show a notice when failures rise')}</label>
      <label><input type="checkbox" checked={form.recordsEnabled} onChange={form.changeRecordsEnabled} />{t('Clear finished internal records automatically')}</label>
      <label>{t('Days to keep finished internal records')}
        <input type="number" min={1} max={3650} step={1} required value={form.recordsDays} onChange={form.changeRecordsDays} /></label>
      <button type="submit">{t('Save cleanup settings')}</button>
    </fieldset>
  </form>;
}
