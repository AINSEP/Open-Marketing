import { ExportSettingsCard } from '@jini-ai/observability/react';
import '@jini-ai/observability/react/styles.css';
import { useT } from '@jini-ai/ui';
import { LoadFailureNotice } from '@jini-ai/ui/panel-kit';
import type { StudioRuntime } from '../../shared/api/index.js';

import { useDiagnosticExportSettings, useExportCredentialForm, type ExportApi } from './DiagnosticExportSettings.hooks.js';

export function DiagnosticExportSettings({ api, runtime }: { api: ExportApi; runtime: StudioRuntime }) {
  const t = useT();
  const { view, endpoint, failed, onSave, retry } = useDiagnosticExportSettings({ api, runtime });
  return <section className="settings-card" data-shell-surface="card">
    <h2>{t('Diagnostic export')}</h2>
    {failed && <LoadFailureNotice message={t('Could not load export settings.')} retryLabel={t('Try again')} retryingLabel={t('Trying again…')}
      onRetry={retry} />}
    {view?.environmentConfigured && <p>{t('Export currently uses launch settings. Saving here overrides them.')}</p>}
    {view && <>
      <ExportSettingsCard value={view.settings} onSave={onSave} translate={t} />
      <ExportCredentialForm key={endpoint} api={api} endpoint={endpoint} />
    </>}
  </section>;
}

function ExportCredentialForm({ api, endpoint }: { api: ExportApi; endpoint: string }) {
  const t = useT();
  const { status, submit } = useExportCredentialForm({ api });
  return <details>
    <summary>{t('Store an export credential')}</summary>
    <form className="jini-obs jini-obs-form" onSubmit={submit}>
      <label className="jini-obs-field">{t('Address of the service')}<input name="endpoint" type="url" maxLength={1024} defaultValue={endpoint} required /></label>
      <label className="jini-obs-field">{t('Name of the stored secret')}<input name="ref" maxLength={64} autoComplete="off" required /></label>
      <label className="jini-obs-field">{t('Credential value')}<input name="value" type="password" maxLength={4096} autoComplete="new-password" required /></label>
      <button className="jini-obs-button" disabled={status === 'saving'} type="submit">{t('Save credential')}</button>
      {status === 'saved' && <p role="status">{t('Export credential saved.')}</p>}
      {status === 'failed' && <p role="alert">{t('Could not save the export credential.')}</p>}
    </form>
  </details>;
}
