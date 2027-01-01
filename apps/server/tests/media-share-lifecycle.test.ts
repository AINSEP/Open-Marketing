import { basename, dirname } from 'node:path';
import { expect, it, vi } from 'vitest';
import { bindMediaSharing, loadMediaSharePlugins } from '../src/composition/media-sharing.js';

const context = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner' as const, ownerId: 'owner' },
    correlationId: 'correlation', traceId: 'trace' };

function discover({ count }: { count: number }) {
    const ids = Array.from({ length: count }, (_, index) => 'provider-' + index);
    return loadMediaSharePlugins({ projectRoot: '.', env: {}, fetch: vi.fn(), registryJson: vi.fn(),
        async entries({ path }) { return basename(path) === 'agent-plugins' ? [...ids, 'unrelated'] : ids.includes(basename(dirname(path))) ? ['media-share.mjs'] : []; },
        async read() { return JSON.stringify({ clientId: 'CLIENT' }); },
        async load({ moduleUrl }) {
            const id = basename(dirname(dirname(moduleUrl)));
            return { createMediaShareProvider: () => ({ id, label: id, priority: 1, expiry: false, upload: vi.fn(), publish: vi.fn(), revoke: vi.fn() }) };
        },
    });
}

it('discovers only packaged providers and retains the ten provider limit', async () => {
    expect((await discover({ count: 10 })).providers).toHaveLength(10);
    await expect(discover({ count: 11 })).rejects.toThrow('Invalid bundled sharing providers');
});

it('reflects disable and reload without losing a recorded share', async () => {
    const plugins = await discover({ count: 1 });
    const provider = 'provider-0';
    let enabled = true;
    const agentPluginState = vi.fn(async () => enabled ? { enabled, bundled: true, revision: 'one', metadata: {} } : null);
    const share = { provider, connectionId: 'conn', operationId: 'saved', createdAt: 1, expiresAt: null, remoteRef: 'file', url: 'https://example.test/file' };
    type Ports = Parameters<typeof bindMediaSharing>[0];
    const ports = { plugins, addons: { agentPluginState }, db: { query: async () => ({ rows: [share] }) },
        integrations: { list: async () => ({ ok: true, value: { items: [{ status: 'saved', connectionId: 'conn' }] } }) } };
    const { sharing } = bindMediaSharing(ports as unknown as Ports);
    const status = () => sharing!.status({ context, mediaId: 'asset' });
    expect(await status()).toMatchObject({ value: { providers: [{ id: provider, connected: true }] } });
    enabled = false;
    expect(await status()).toMatchObject({ value: { providers: [], shares: [{ provider, url: share.url }] } });
    enabled = true;
    expect(await status()).toMatchObject({ value: { providers: [{ id: provider, connected: true }] } });
});
