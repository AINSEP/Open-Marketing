import { expect, it, vi } from 'vitest';
import { curatedConnectors } from '@jini-ai/connectors/catalog';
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
    expect(result.listings.map(listing => listing.title)).toEqual([...curatedConnectors.map(listing => listing.title), 'docs']);
    expect(result.listings[0]?.source).toBe('curated');
    expect(fetch).toHaveBeenCalledWith(expect.objectContaining({ url: expect.stringContaining('registry.modelcontextprotocol.io') }));
    expect(clock.nowMs).toHaveBeenCalled();
    expect(cache.set).toHaveBeenCalledWith(expect.objectContaining({ expiresAtMs: expect.any(Number) }));
});

it('finds a built-in listing without requiring a registry response', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 503 }));
    const catalog = bindConnectorCatalog({ fetch, cache: { get: () => undefined, set: () => undefined }, clock: { nowMs: () => 2000 } });
    const [builtIn] = curatedConnectors;
    const match = await catalog.find({ id: builtIn?.id ?? '' });
    expect(match).toEqual(builtIn);
    expect(fetch).not.toHaveBeenCalled();
});
