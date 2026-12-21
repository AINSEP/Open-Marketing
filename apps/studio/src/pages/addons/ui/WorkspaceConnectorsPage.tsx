import { ConnectorUiProvider, ConnectorsPage, type ConnectorUiPorts } from '@jini-ai/connectors/react';
import { useT } from '@jini-ai/ui';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { useWorkspaceConnectors } from './workspace-connectors.hooks.js';

export function WorkspaceConnectorsPage({ ports, host }: { ports?: Pick<ConnectorUiPorts, 'catalog' | 'installer'>; host?: { api: StudioApiPort; runtime: StudioRuntime } }) {
  const t = useT();
  const page = useWorkspaceConnectors({ ports, t, host });
  return <ConnectorUiProvider ports={page.uiPorts}>
    <ConnectorsPage useCatalogHook={page.useCatalog} />
  </ConnectorUiProvider>;
}
