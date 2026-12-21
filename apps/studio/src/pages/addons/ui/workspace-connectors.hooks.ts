import { useMemo } from 'react';
import type { useT } from '@jini-ai/ui';
import { useConnectorCatalog, type ConnectorUiPorts } from '@jini-ai/connectors/react';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { bindStudioConnectorCatalog } from './connector-catalog-api.js';

type ConnectorPorts = Pick<ConnectorUiPorts, 'catalog' | 'installer'>;

async function unavailable(): Promise<never> {
  throw new Error('The workspace server has no MCP connector service.');
}

const unavailablePorts: ConnectorPorts = {
  catalog: { list: unavailable, find: unavailable },
  installer: { list: unavailable, connect: unavailable, disconnect: unavailable },
};

/** Keep the Jini page mounted while reporting an unavailable server capability. */
export function useWorkspaceConnectors({ ports, t, host }: { ports?: ConnectorPorts; t: ReturnType<typeof useT>; host?: { api: StudioApiPort; runtime: StudioRuntime } }) {
  const api = host?.api;
  const runtime = host?.runtime;
  const catalogPort = useMemo(() => ports?.catalog ?? (api && runtime ? bindStudioConnectorCatalog({ api, runtime }) : unavailablePorts.catalog),
    [api, runtime, ports?.catalog]);
  const catalog = useConnectorCatalog({ catalog: catalogPort });
  const uiPorts: ConnectorUiPorts = {
    catalog: catalogPort,
    installer: ports?.installer ?? unavailablePorts.installer,
    copy: {
      pageTitle: t('MCP connector catalog'),
      settingsLink: '#/addons/agent-plugins',
      settingsLabel: t('Connect an ad or social account'),
      searchPlaceholder: t('Search connectors'),
      showCommunityLabel: t('Show community connectors'),
      pasteUrlLabel: t('MCP server URL'),
      urlPlaceholder: 'https://example.com/mcp',
      connectAction: t('Connect'),
      connectingAction: t('Connecting…'),
      connectedStatus: t('Connected'),
      needsAuthStatus: t('Sign in'),
      disconnectAction: t('Disconnect'),
      verifiedBadge: t('Verified publisher'),
      communityBadge: t('Community publisher'),
      emptyState: t('No connectors found.'),
      loadingState: t('Loading connectors…'),
      errorState: catalog.error?.message ?? t('The connector catalog is unavailable.'),
      invalidUrl: t('Enter a valid HTTPS MCP server URL.'),
      retryAction: t('Retry'),
      checkSignInAction: t('Check sign-in status'),
    },
  };
  return { uiPorts, useCatalog: () => catalog };
}
