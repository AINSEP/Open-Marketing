import { useT } from '@jini-ai/ui';
import { useLocalStorageSettings } from './local-storage-settings.hooks.js';
import { SaveFailure } from './SaveFailure.js';
import { useBackupForm, type BackupApi } from './DatabaseBackupSettings.hooks.js';
import type { DatabaseBackupView } from '@open-marketing/contracts';
import type { StudioRuntime } from '../../shared/api/index.js';

export function DatabaseBackupSettings(props: { api: BackupApi; runtime: StudioRuntime }) {
  const t = useT();
  const settings = useLocalStorageSettings(props);
  const { view } = settings;
  return <section className="settings-card" data-shell-surface="card" aria-labelledby="database-backup-title">
    <h2 id="database-backup-title">{t('Database backups')}</h2>
    {view && <BackupForm key={String(view.enabled) + view.keep} view={view} busy={settings.busy} save={settings.save} />}
    {view && <BackupStatus view={view} />}
    {settings.loadFailed && <p role="alert">{t('Backup settings could not be loaded.')}</p>}
    {settings.saveFailure && <SaveFailure reason={settings.saveFailure} />}
    <button type="button" disabled={settings.busy} onClick={settings.refresh}>{t('Refresh status')}</button>
    <p>{t('Backup folder')} <code>database-backups</code></p>
  </section>;
}

function BackupForm({ view, busy, save }: { view: DatabaseBackupView; busy: boolean; save: (input: Parameters<BackupApi['write']>[0]) => Promise<void> }) {
  const t = useT();
  const form = useBackupForm({ view, save });
  return <form onSubmit={form.submit}>
    <fieldset disabled={busy}>
      <label><input type="checkbox" checked={form.enabled} onChange={form.changeEnabled} />
        {t('Create a local database backup each day')}</label>
      <label>{t('Daily copies to keep')}
        <input type="number" min={1} max={365} step={1} required value={form.keep} onChange={form.changeKeep} /></label>
      <button type="submit">{t('Save backup settings')}</button>
    </fieldset>
  </form>;
}

function BackupStatus({ view }: { view: DatabaseBackupView }) {
  const t = useT();
  return <div role="status">
    {view.enabled && view.status === 'low-space' && <p>{t('Backup skipped because disk space was too low.')}</p>}
    {view.enabled && view.status === 'failed' && <p>{t('A database backup could not be completed.')}</p>}
    {view.lastBackupDay && <p>{t('Last backup (UTC)')} <time dateTime={view.lastBackupDay}>{view.lastBackupDay}</time></p>}
  </div>;
}
