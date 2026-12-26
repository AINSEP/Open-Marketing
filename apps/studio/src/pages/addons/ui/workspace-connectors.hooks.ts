import { createElement, useEffect, useMemo } from 'react';
import type { useT } from '@jini-ai/ui';
import { defaultConnectorsTabs, useConnectorCatalog, useConnectorInstaller, type ConnectorErrorText, type ConnectorUiPorts } from '@jini-ai/connectors/react';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { bindStudioConnectorCatalog, bindStudioConnectorInstaller } from './connector-catalog-api.js';

import { ConnectorGrantsPanel } from "./ConnectorGrantsPanel.js";

type ConnectorPorts = Pick<ConnectorUiPorts, 'catalog' | 'installer'>;

async function unavailable(): Promise<never> {
  throw new Error('CONNECTOR_INSTALLER_UNAVAILABLE: The workspace server has no connector service.');
}

const unavailablePorts: ConnectorPorts = {
  catalog: { list: unavailable, find: unavailable },
  installer: { list: unavailable, connect: unavailable, disconnect: unavailable },
};

/** The code in front of a connector failure is for the log, not for the screen. */
const connectorCode = /^(?:CONNECTOR|OAUTH)_[A-Z0-9_]+: /;

/** Say what the server said, in place of Jini's general sentence. Jini shows the code beside it. */
const connectorErrorWords: ConnectorErrorText = (_code, failure) => {
  const messages = [failure.cause instanceof Error ? failure.cause.message : '', failure.message];
  return messages.find(message => connectorCode.test(message))?.replace(connectorCode, '');
};

/** Keep the Jini page mounted while reporting an unavailable server capability. */
export function useWorkspaceConnectors({ ports, t, host }: { ports?: ConnectorPorts; t: ReturnType<typeof useT>; host?: { api: StudioApiPort; runtime: StudioRuntime } }) {
  const api = host?.api;
  const runtime = host?.runtime;
  const catalogPort = useMemo(() => ports?.catalog ?? (api && runtime ? bindStudioConnectorCatalog({ api, runtime }) : unavailablePorts.catalog),
    [api, runtime, ports?.catalog]);
  const installer = useMemo(() => ports?.installer ?? (api && runtime ? bindStudioConnectorInstaller({ api, runtime }) : unavailablePorts.installer),
    [api, runtime, ports?.installer]);
  const catalog = useConnectorCatalog({ catalog: catalogPort });
  const installation = useConnectorInstaller({ installer });
  const { refresh } = installation;
  useEffect(() => {
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [refresh]);
  useConnectorFailureLog({ message: connectorCode.test(installation.error?.message ?? '') ? installation.error?.message : undefined });
  useConnectorFailureLog({ message: catalog.error?.message });
  const uiPorts: ConnectorUiPorts = {
    catalog: catalogPort,
    installer,
    copy: {
      pageTitle: t('Connector catalog'),
      settingsLink: '#/addons/agent-plugins',
      settingsLabel: t('Connect an ad or social account'),
      searchPlaceholder: t('Search connectors'),
      showCommunityLabel: t('Also show community-made connectors'),
      pasteUrlLabel: t('Add a connector by web address'),
      urlPlaceholder: 'https://example.com',
      connectAction: t('Connect'),
      connectingAction: t('Connecting…'),
      connectedStatus: t('Connected'),
      needsAuthStatus: t('Sign in'),
      disconnectAction: t('Disconnect'),
      verifiedBadge: t('Verified publisher'),
      communityBadge: t('Community publisher'),
      emptyState: t('No connectors found.'),
      loadingState: t('Loading connectors…'),
      errorState: catalog.error?.message.replace(connectorCode, '') ?? t('The connector catalog is unavailable.'),
      invalidUrl: t('Enter a valid HTTPS connector address.'),
      retryAction: t('Retry'),
      checkSignInAction: t('Check sign-in status'),
      addConnectorAction: t('Add connector'),
      closeAction: t('Close'),
      noneAddedState: t('No connectors added yet'),
      disabledStatus: t('Turned off'),
      signedInStatus: t('Signed in'),
      curatedSourceLabel: t('Curated'),
      registrySourceLabel: t('Registry'),
      urlSourceLabel: t('Pasted URL'),
    },
  };
  const latest = installation.lastConnect?.result ?? installation.urlConnect?.result;
  const grants = api?.connectorGrants;
  const tabs = grants ? [...defaultConnectorsTabs, {
    id: 'grants', label: t('Connector grants'), render: () => createElement(ConnectorGrantsPanel, { grants }),
  }] : undefined;
  return { uiPorts, tabs, useCatalog: () => catalog, useInstaller: () => installation, errorText: connectorErrorWords,
    signInReady: latest?.status === 'needs_auth' && Boolean(latest.authUrl) };
}

function useConnectorFailureLog({ message }: { message?: string }): void {
  useEffect(() => { if (message) console.warn('A connector request failed.', message); }, [message]);
}
