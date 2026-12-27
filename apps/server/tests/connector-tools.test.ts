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
    expect(tool?.description).toContain('Use a single clear match.');
    expect(tool?.description).toContain('If several plausible entries match, show their publishers and verification status and ask which to use.');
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

it('accepts another-origin HTTPS sign-in endpoints and still refuses plain HTTP or a wrong issuer', async () => {
    const { createIssuerBoundDiscoveryPolicy } = await import('@jini-ai/oauth');
    const issuer = 'https://mcp.example.org';
    const policy = createIssuerBoundDiscoveryPolicy({});
    const check = (document: Record<string, string>) => () => policy.assertMetadata({ issuer, document: { issuer, ...document } });
    const unsafe = expect.objectContaining({ code: 'OAUTH_UNSAFE_ENDPOINT' });
    expect(check({ registration_endpoint: 'https://login.example.org/oauth2/register' })).not.toThrow();
    expect(check({ registration_endpoint: 'http://login.example.org/oauth2/register' })).toThrow(unsafe);
    expect(check({ issuer: 'https://login.example.org' })).toThrow('issuer does not equal the requested issuer');
});

it('says the target changed, not that the person declined, when the approved card no longer matches', async () => {
    const connect = vi.fn();
    const hosted = { installer: { connect, list: vi.fn(), disconnect: vi.fn() } };
    const definitions = connectorCatalogDefinitions({ hosted: hosted as never,
        catalog: { list: async () => ({ listings: [listing], dropped: 0, nextCursor: null, stale: false }), find: async () => listing } });
    const tool = definitions.find(entry => entry.name === 'connect_connector')!;
    const review = await tool.prepareReview!({ context, input: { id: listing.id } });
    if (!review.ok) throw new Error(review.error.message);
    const result = await tool.invoke({ context, input: { id: listing.id }, reviewed: { arguments: { ...review.value, reviewFacts: [] } } as never });
    expect(result).toMatchObject({ ok: false, error: { message: expect.stringContaining('CONNECTOR_APPROVAL_STALE') } });
    expect(connect).not.toHaveBeenCalled();
});
