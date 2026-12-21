import type { ConnectorListing } from '@jini-ai/connectors/ports';

export const curatedConnectors: readonly ConnectorListing[] = [{
    id: 'dev.composio/gmail',
    name: 'dev.composio/gmail',
    publisher: 'dev.composio',
    title: 'Gmail (via Composio)',
    description: 'Read email and draft messages after signing in and granting access.',
    version: '1.0.0',
    transport: 'remote',
    remoteUrl: 'https://connect.composio.dev/mcp',
    auth: 'oauth',
    requiredHeaders: [],
    verifiedPublisher: true,
    source: 'curated',
}];
