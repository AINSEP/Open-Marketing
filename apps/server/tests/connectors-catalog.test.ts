import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';
import { bindConnectorCatalog } from '../src/composition/connectors-catalog.js';

const docs = {
    server: { name: 'example.org/docs', version: '1.0.0', remotes: [{ type: 'streamable-http', url: 'https://mcp.example.org/docs' }] },
};
const shipped = { directory: fileURLToPath(new URL('../../../content/connector-servers', import.meta.url)), skipped: () => undefined };
const idle = { fetch: vi.fn(async () => new Response(null, { status: 503 })), cache: { get: () => undefined, set: () => undefined },
    clock: { nowMs: () => 2000 } };

it('binds the registry transport, cache, and clock and places the shipped listings first', async () => {
    const fetch = vi.fn(async () => Response.json({ servers: [docs] }));
    const cache = { get: vi.fn(() => undefined), set: vi.fn() };
    const clock = { nowMs: vi.fn(() => 2000) };
    const catalog = bindConnectorCatalog({ fetch, cache, clock, ...shipped });
    const result = await catalog.list();
    expect(result.listings.map(listing => listing.title)).toEqual(['Notion', 'Linear', 'Composio', 'docs']);
    expect(result.listings.slice(0, 3)).toEqual(Array.from({ length: 3 }, () => expect.objectContaining({ source: 'curated', auth: 'oauth', verifiedPublisher: true })));
    expect(fetch).toHaveBeenCalledWith(expect.objectContaining({ url: expect.stringContaining('registry.modelcontextprotocol.io') }));
    expect(clock.nowMs).toHaveBeenCalled();
    expect(cache.set).toHaveBeenCalledWith(expect.objectContaining({ expiresAtMs: expect.any(Number) }));
});

it('finds a shipped listing without requiring a registry response', async () => {
    const catalog = bindConnectorCatalog({ ...idle, ...shipped });
    const match = await catalog.find({ id: 'com.notion/mcp' });
    expect(match).toEqual(expect.objectContaining({ title: 'Notion', source: 'curated', remoteUrl: 'https://mcp.notion.com/mcp' }));
    expect(idle.fetch).not.toHaveBeenCalled();
});

it('offers the good files in name order and reports a bad one', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'om-connectors-'));
    const definition = ({ name }: { name: string }) => JSON.stringify({ name: 'example.org/' + name, title: name, description: name,
        version: '1.0.0', remotes: [{ type: 'streamable-http', url: 'https://mcp.example.org/' + name }] });
    try {
        await writeFile(join(directory, '20-second.json'), definition({ name: 'second' }));
        await writeFile(join(directory, '10-first.json'), definition({ name: 'first' }));
        await writeFile(join(directory, '15-broken.json'), '{');
        await writeFile(join(directory, 'notes.txt'), 'not a connector');
        const skipped = vi.fn();
        const catalog = bindConnectorCatalog({ ...idle, fetch: async () => Response.json({ servers: [] }), directory, skipped });
        expect((await catalog.list()).listings.map(listing => listing.title)).toEqual(['first', 'second']);
        expect(skipped.mock.calls).toEqual([[{ file: '15-broken.json' }]]);
    } finally { await rm(directory, { recursive: true, force: true }); }
});

it('keeps the registry listings when the folder is missing', async () => {
    const skipped = vi.fn();
    const catalog = bindConnectorCatalog({ ...idle, fetch: async () => Response.json({ servers: [docs] }),
        directory: join(tmpdir(), 'om-connectors-missing', 'nowhere'), skipped });
    expect((await catalog.list()).listings.map(listing => listing.title)).toEqual(['docs']);
    expect(skipped).toHaveBeenCalledExactlyOnceWith({});
});
