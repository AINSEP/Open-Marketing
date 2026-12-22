import { expect, it, vi } from 'vitest';
import type { ConnectorListing } from '@jini-ai/connectors/ports';
import { connectorCatalogDefinitions } from '../src/om-tools/connectors.js';

const listing: ConnectorListing = {
    id: 'example.org/docs', name: 'example.org/docs', publisher: 'example.org', title: 'Example Docs',
    description: 'Search documents', version: '1.0.0', transport: 'remote', remoteUrl: 'https://mcp.example.org/docs',
    auth: 'oauth', requiredHeaders: [], verifiedPublisher: false, source: 'registry',
};
const context = {
    scope: { ownerId: 'owner', workspaceId: 'workspace' },
    principal: { kind: 'owner', ownerId: 'owner' } as const,
    correlationId: 'operation', traceId: 'trace',
};

it('registers discovery and returns all catalog matches without installing one', async () => {
    const second = { ...listing, id: 'example.org/library', title: 'Example Library' };
    const list = vi.fn(async () => ({ listings: [listing, second], dropped: 0, nextCursor: null, stale: false }));
    const definitions = connectorCatalogDefinitions({ catalog: { list, find: async () => undefined } });
    const tool = definitions.find(entry => entry.name === 'find_connector');
    expect(tool?.description).toContain('ask the owner which connector to use');
    const result = await tool?.invoke({ context, input: { query: 'docs' } });
    expect(result).toMatchObject({ ok: true, value: { connectors: [{ id: listing.id }, { id: second.id }] } });
    expect(list).toHaveBeenCalledWith({ query: 'docs', includeCommunity: true });
});

it('keeps the full catalog listing for Studio', async () => {
    const page = { listings: [listing], dropped: 0, nextCursor: null, stale: false };
    const definitions = connectorCatalogDefinitions({ catalog: { list: async () => page, find: async () => undefined } });
    const tool = definitions.find(entry => entry.name === 'om_connector_catalog');
    expect(await tool?.invoke({ context, input: {} })).toEqual({ ok: true, value: page });
});

it('keeps the issuer-bound registration refusal on cross-origin metadata', async () => {
    const { createIssuerBoundDiscoveryPolicy } = await import('@jini-ai/oauth');
    const issuer = 'https://mcp.example.org';
    const policy = createIssuerBoundDiscoveryPolicy({});
    expect(() => policy.assertMetadata({ issuer, document: { issuer,
        registration_endpoint: 'https://login.example.org/oauth2/register' } })).toThrow(expect.objectContaining({
        code: 'OAUTH_UNSAFE_ENDPOINT',
        message: "OAuth metadata registration_endpoint does not share the issuer's HTTPS origin",
    }));
});
