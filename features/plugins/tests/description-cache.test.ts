import { expect, it, vi } from 'vitest';
import { createPluginService, createMemoryPluginRepo, createMemoryPluginAudit, createMemoryPluginObserver } from '../index.js';
import type { AddonDescription, AddonPackageAdapter } from '../index.js';
import { context } from './fixtures/plugin.js';

const addon = { id: 'demo', kind: 'skill' as const, name: 'Demo', version: '1', description: '', revision: 'revision1', enabled: true };
const selected = { context, kind: addon.kind, id: addon.id, revision: addon.revision };
async function fixture() {
    const repo = createMemoryPluginRepo({});
    await repo.save({ context, addon });
    const describe = vi.fn(async (): Promise<AddonDescription> => ({ effects: ['read'] }));
    const backend: AddonPackageAdapter = { describe, async setEnabled() {}, async remove() {},
        async prepare() { throw new Error('unused'); } };
    let operation = 0;
    const service = createPluginService({ repo, packages: { plugin: backend, 'agent-plugin': backend, skill: backend },
        audit: createMemoryPluginAudit({}), observer: createMemoryPluginObserver({}), ids: { next: () => 'operation-' + ++operation },
        async decodeUpload() { throw new Error('unused'); }, async runningJobs() { return { ok: true, value: 0 }; } });
    return { repo, service, describe };
}

it('builds once for parallel callers and reads nothing on a second call', async () => {
    const f = await fixture();
    await Promise.all([f.service.describe(selected), f.service.describe(selected), f.service.describe(selected)]);
    expect(await f.service.describe(selected)).toEqual({ ok: true, value: { effects: ['read'] } });
    expect(f.describe).toHaveBeenCalledTimes(1);
});

it('refuses a disabled plugin and builds again after it changes', async () => {
    const f = await fixture();
    await f.service.describe(selected);
    const request = { kind: addon.kind, id: addon.id };
    await f.service.setEnabled({ context, request: { ...request, enabled: false } });
    expect(await f.service.describe(selected)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    await f.service.setEnabled({ context, request: { ...request, enabled: true } });
    await f.service.describe(selected);
    expect(f.describe).toHaveBeenCalledTimes(2);
    await f.repo.save({ context, addon: { ...addon, revision: 'revision2' } });
    await f.service.describe({ ...selected, revision: 'revision2' });
    expect(f.describe).toHaveBeenCalledTimes(3);
});

it('retries after a failed build', async () => {
    const f = await fixture();
    f.describe.mockRejectedValueOnce(new Error('disk'));
    expect(await f.service.describe(selected)).toMatchObject({ ok: false });
    expect(await f.service.describe(selected)).toMatchObject({ ok: true });
    expect(f.describe).toHaveBeenCalledTimes(2);
});
