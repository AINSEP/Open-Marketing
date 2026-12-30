import { describe, expect, it, vi } from 'vitest';
import type { CallContext } from '@open-marketing/contracts';
import { adChoicesTool } from '../src/composition/ad-choices.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' },
    correlationId: 'call-1', traceId: 'trace-1', runId: 'run-1' };
const selection = { pluginId: 'sample-ads', connectionId: 'saved' };

function harness(required: { discovered?: unknown; lists?: boolean }) {
    const discover = vi.fn(async () => ({ ok: true as const, value: required.discovered }));
    const invokeCapability = vi.fn(async () => ({ ok: true as const, value: { items: [{ id: '201', label: 'Spring buyers' }], hasMore: true } }));
    const definitions = vi.fn(async () => ({ ok: true as const, value: required.lists === false ? []
        : [{ name: 'vendor_sample_ads_accounts_discover', connectionOnly: true, effects: ['read'], invoke: discover }] }));
    const tool = adChoicesTool({ context, ids: { next: () => 'op-1' }, plugins: { definitions, invokeCapability } as never });
    return { discover, invokeCapability, call: (required: { input: unknown }) => tool.invoke({ context, input: required.input }) };
}

describe('om_ad_choices', () => {
    it('lists accounts through connection-only discovery without an account', async () => {
        const f = harness({ discovered: { accounts: [{ accountId: '11', label: 'Shop' }, { accountId: '12' }], hasMore: false } });
        expect(await f.call({ input: { ...selection, accountId: null, kind: 'account' } })).toEqual({ ok: true,
            value: { items: [{ id: '11', label: 'Shop' }, { id: '12', label: '12' }], hasMore: false } });
        expect(f.discover).toHaveBeenCalledWith(expect.objectContaining({ input: { connectionId: 'saved', accountId: null, operationId: 'op-1', arguments: {} } }));
        expect(f.invokeCapability).not.toHaveBeenCalled();
    });
    it('checks one typed account ID through the same discovery read', async () => {
        const f = harness({ discovered: { accounts: [], hasMore: false } });
        expect(await f.call({ input: { ...selection, accountId: '99', kind: 'account' } })).toEqual({ ok: true, value: { items: [], hasMore: false } });
        expect(f.discover).toHaveBeenCalledWith(expect.objectContaining({ input: { connectionId: 'saved', accountId: null, operationId: 'op-1', arguments: { accountId: '99' } } }));
    });
    for (const kind of ['audience', 'campaign']) it(`refuses a ${kind} list without an account before reading anything`, async () => {
        const f = harness({});
        expect(await f.call({ input: { ...selection, accountId: null, kind } })).toMatchObject({ ok: false,
            error: { code: 'invalid_input', message: expect.stringContaining('accountId is required') } });
        expect(f.invokeCapability).not.toHaveBeenCalled();
        expect(f.discover).not.toHaveBeenCalled();
    });
    it('reads an account list through the checked capability path', async () => {
        const f = harness({});
        expect(await f.call({ input: { ...selection, accountId: '11', kind: 'campaign' } })).toMatchObject({ ok: true, value: { hasMore: true } });
        expect(f.invokeCapability).toHaveBeenCalledWith(expect.objectContaining({ pluginId: 'sample-ads', capabilityId: 'ad.choices.list.v1',
            connection: { connectionId: 'saved', accountId: '11' }, input: { kind: 'campaign' } }), { signal: undefined });
    });
    it('is unavailable when the plugin cannot list accounts', async () => {
        const f = harness({ lists: false });
        expect(await f.call({ input: { ...selection, accountId: null, kind: 'account' } })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    });
});
