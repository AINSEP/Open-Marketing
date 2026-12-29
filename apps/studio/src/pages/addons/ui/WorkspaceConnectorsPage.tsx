import { ConnectorUiProvider, ConnectorsPage, type ConnectorUiPorts } from '@jini-ai/connectors/react';
import { useT } from '@jini-ai/ui';
import { Dialog, Switch } from '@jini-ai/ui-kit/react';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { useWorkspaceConnectors } from './workspace-connectors.hooks.js';
import '../connector-dialog.css';

const connectorKit = { Dialog, Switch };

export function WorkspaceConnectorsPage({ ports, host }: { ports?: Pick<ConnectorUiPorts, 'catalog' | 'installer'>; host?: { api: StudioApiPort; runtime: StudioRuntime } }) {
  const t = useT();
  const page = useWorkspaceConnectors({ ports, t, host });
  return <ConnectorUiProvider ports={page.uiPorts}>
    <ConnectorsPage showTitle={!host} kit={connectorKit} useCatalogHook={page.useCatalog} useInstallerHook={page.useInstaller} errorText={page.errorText} tabs={page.tabs} />
    {page.signInReady && <p role="status">{t('Connector sign-in is ready. Open the sign-in link to continue.')}</p>}
  </ConnectorUiProvider>;
}
