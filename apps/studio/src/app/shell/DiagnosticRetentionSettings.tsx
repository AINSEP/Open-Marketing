import { useI18n, useT } from '@jini-ai/ui';
import type { DiagnosticRetentionView, RecordStorageView } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { useAgeSettings, useLocalStorageSettings } from './local-storage-settings.hooks.js';
import { SaveFailure } from './SaveFailure.js';

type RetentionApi = NonNullable<StudioApiPort['diagnosticRetention']>;

export function DiagnosticRetentionSettings(props: { api: RetentionApi; runtime: StudioRuntime }) {
  const t = useT();
  const { view, busy, loadFailed, saveFailure, refresh, save } = useLocalStorageSettings(props);
  return <section className="settings-card" data-shell-surface="card" aria-labelledby="local-cleanup-title">
    <h2 id="local-cleanup-title">{t('Local cleanup')}</h2>
    <p>{t('Clears old logs, traces, temporary files, caches and crash dumps.')}</p>
    {view && <RetentionForm key={JSON.stringify([view.enabled, view.days, view.failureNotices, view.recordsEnabled, view.recordsDays, view.recordTableLimitMb, view.recordTotalLimitMb])} view={view} busy={busy} save={save} />}
    {view?.recordsApproval === 'pending' && <p role="status">{t('Approve the first cleanup in Activity.')} <a href="#activity?tab=alerts">{t('Activity')}</a></p>}
    {view?.recordsApproval === 'declined' && <p role="status">{t('Cleanup approval was declined. Turn internal cleanup off and back on to request approval again.')}</p>}
    {view?.traceRestartRequired && <p role="status">{t('Restart the app to apply the new trace policy.')}</p>}
    {loadFailed && <p role="alert">{t('Cleanup settings could not be loaded.')}</p>}
    {saveFailure && <SaveFailure reason={saveFailure} />}
    {view?.recordStorage && <RecordStorage status={view.recordStorage} />}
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
      <label>{t('Limit per internal table (MB)')}
        <input type="number" min={1} max={1000000} step={1} required value={form.recordTableLimitMb} onChange={form.changeRecordTableLimit} /></label>
      <label>{t('Combined internal table limit (MB)')}
        <input type="number" min={1} max={1000000} step={1} required value={form.recordTotalLimitMb} onChange={form.changeRecordTotalLimit} /></label>
      <button type="submit">{t('Save cleanup settings')}</button>
    </fieldset>
  </form>;
}

const tableLabels: Record<NonNullable<RecordStorageView['tables']>[number]['name'], string> = {
  job: 'Jobs', job_attempt: 'Job attempts', server_tool_operations: 'Tool operations',
  om_assistant_runs: 'Engine runs', jini_event_log_runs: 'Engine event cursors', jini_event_log_entries: 'Engine events',
  audit_entry: 'Audit log', ai_chats: 'Chats', ai_chat_messages: 'Chat messages', om_chat_turns: 'Saved chat turns',
  om_chat_turn_events: 'Saved chat events', assistant_run_attempts: 'Assistant run attempts',
  om_retired_job: 'Retired job receipts', om_retired_run: 'Retired run receipts', om_retired_tool_operation: 'Retired tool receipts',
};

function formatStorageSize({ bytes, mb, kb }: { bytes: number; mb: Intl.NumberFormat; kb: Intl.NumberFormat }) {
  return bytes >= 1_000_000 ? mb.format(bytes / 1_000_000) : kb.format(bytes / 1_000);
}

function RecordStorage({ status }: { status: RecordStorageView }) {
  const { t, locale } = useI18n();
  const mb = new Intl.NumberFormat(locale, { maximumFractionDigits: 2, style: 'unit', unit: 'megabyte' });
  const kb = new Intl.NumberFormat(locale, { maximumFractionDigits: 1, style: 'unit', unit: 'kilobyte' });
  const protectedTables = new Set<string>(status.protectedTablesOverLimit);
  const rows = [];
  for (const row of status.tables ?? []) {
    rows.push(<tr key={row.name}>
      <th scope="row">{t(tableLabels[row.name])}</th>
      <td>{formatStorageSize({ ...row, mb, kb })}{protectedTables.has(row.name) && <> · {t('Protected records exceed this limit.')}</>}</td>
    </tr>);
  }
  return <div className="record-storage">
    <h3>{t('Database storage')}</h3>
    <dl>
      <dt>{t('Database allocation')}</dt><dd>{formatStorageSize({ bytes: status.databaseBytes, mb, kb })}</dd>
      <dt>{t('Available for reuse by SQLite')}</dt><dd>{formatStorageSize({ bytes: status.reusableBytes, mb, kb })}</dd>
      {status.recordsBytes !== null && <><dt>{t('Internal tables combined')}</dt><dd>{formatStorageSize({ bytes: status.recordsBytes, mb, kb })}</dd></>}
    </dl>
    {status.protectedTotalOverLimit && <p role="status">{t('Protected records keep the internal tables above the combined limit.')}</p>}
    {status.tables ? <table>
      <thead><tr><th scope="col">{t('Table')}</th><th scope="col">{t('Allocated size')}</th></tr></thead>
      <tbody>{rows}</tbody>
    </table> : <p role="status">{t('Table sizes are unavailable in this SQLite build.')}</p>}
  </div>;
}
