import { ConnectorUiProvider, ConnectorsPage, type ConnectorUiPorts } from '@jini-ai/connectors/react';
import { useT } from '@jini-ai/ui';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import type { MouseEventHandler } from 'react';
import { useWorkspaceConnectors } from './workspace-connectors.hooks.js';
import { LoadFailure } from '../../../shared/ui/LoadFailure.js';
import { RetryButton } from '../../../shared/ui/RetryButton.js';

export function WorkspaceConnectorsPage({ ports, host }: { ports?: Pick<ConnectorUiPorts, 'catalog' | 'installer'>; host?: { api: StudioApiPort; runtime: StudioRuntime } }) {
  const t = useT();
  const page = useWorkspaceConnectors({ ports, t, host });
  return <ConnectorUiProvider ports={page.uiPorts}>
    <ConnectorsPage useCatalogHook={page.useCatalog} useInstallerHook={page.useInstaller} />
    <SavedConnectorActions rows={page.recovery} />
    {page.failureText && <LoadFailure message={t(page.failureText)} onRetry={page.retry} />}
    {page.catalogFailed && !page.failureText && <RetryButton onRetry={page.retry} />}
    {page.signInReady && <p role="status">{t('Connector sign-in is ready. Open the sign-in link to continue.')}</p>}
  </ConnectorUiProvider>;
}


function SavedConnectorActions({ rows }: { rows: readonly { id: string; title: string; remove: MouseEventHandler<HTMLButtonElement> }[] }) {
  const t = useT();
  if (rows.length === 0) return null;
  return <section aria-label={t('Other saved connectors')}>
    <ul>{rows.map(renderSavedConnector)}</ul>
  </section>;
}

function renderSavedConnector(row: { id: string; title: string; remove: MouseEventHandler<HTMLButtonElement> }) {
  return <SavedConnector key={row.id} title={row.title} remove={row.remove} />;
}

function SavedConnector({ title, remove }: { title: string; remove: MouseEventHandler<HTMLButtonElement> }) {
  const t = useT();
  return <li>{title} <button type="button" onClick={remove}>{t('Disconnect')}</button></li>;
}
