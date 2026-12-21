import { ConnectorUiProvider, ConnectorsPage, type ConnectorUiPorts } from '@jini-ai/connectors/react';
import { useT } from '@jini-ai/ui';
import { useWorkspaceConnectors } from './workspace-connectors.hooks.js';

export function WorkspaceConnectorsPage({ ports }: { ports?: Pick<ConnectorUiPorts, 'catalog' | 'installer'> }) {
  const t = useT();
  const page = useWorkspaceConnectors({ ports, t });
  return <ConnectorUiProvider ports={page}>
    <ConnectorsPage />
  </ConnectorUiProvider>;
}
