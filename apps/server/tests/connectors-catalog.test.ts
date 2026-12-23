import { expect, it, vi } from 'vitest';
import { bindConnectorCatalog } from '../src/composition/connectors-catalog.js';

const docs = {
    server: { name: 'example.org/docs', version: '1.0.0', remotes: [{ type: 'streamable-http', url: 'https://mcp.example.org/docs' }] },
};

it('binds the registry transport, cache, and clock and places the built-in listings first', async () => {
    const fetch = vi.fn(async () => Response.json({ servers: [docs] }));
    const cache = { get: vi.fn(() => undefined), set: vi.fn() };
    const clock = { nowMs: vi.fn(() => 2000) };
    const catalog = bindConnectorCatalog({ fetch, cache, clock });
    const result = await catalog.list();
    expect(result.listings.map(listing => listing.title)).toEqual(['Notion', 'Linear', 'Composio', 'docs']);
    expect(result.listings.slice(0, 3)).toEqual(Array.from({ length: 3 }, () => expect.objectContaining({ source: 'curated', auth: 'oauth', verifiedPublisher: true })));
    expect(fetch).toHaveBeenCalledWith(expect.objectContaining({ url: expect.stringContaining('registry.modelcontextprotocol.io') }));
    expect(clock.nowMs).toHaveBeenCalled();
    expect(cache.set).toHaveBeenCalledWith(expect.objectContaining({ expiresAtMs: expect.any(Number) }));
});

it('finds a built-in listing without requiring a registry response', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 503 }));
    const catalog = bindConnectorCatalog({ fetch, cache: { get: () => undefined, set: () => undefined }, clock: { nowMs: () => 2000 } });
    const match = await catalog.find({ id: 'com.notion/mcp' });
    expect(match).toEqual(expect.objectContaining({ title: 'Notion', source: 'curated', remoteUrl: 'https://mcp.notion.com/mcp' }));
    expect(fetch).not.toHaveBeenCalled();
});
