import { expect, it } from 'vitest';
import { campaignStatusOutputSchema, type CallContext, type Outcome } from '@open-marketing/contracts';
import { digestArguments, type HaltReceipt } from '@open-marketing/safety';
import { buildHaltTargets, verifyHaltTarget, type HaltTargetPorts } from '../src/composition/halt-targets.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
    principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace' };
const receipt: HaltReceipt = { haltId: 'halt', adAccountId: '123', epoch: 2, remoteStatus: 'pending' };
const revision = 'a'.repeat(64);
function value<T>({ result }: { result: Outcome<T> }): T { if (!result.ok) throw new Error(result.error.message); return result.value; }

function ports(overrides: Partial<HaltTargetPorts> = {}): HaltTargetPorts {
    return { ids: { next: () => 'stop-operation' },
        async listConnections() { return { ok: true, value: [{ connectionId: 'connection', pluginId: 'meta-ads' }] }; },
        async definitions() { return { ok: true, value: [{ sourcePackage: { id: 'meta-ads' }, revision }] }; },
        async deployedCampaigns() { return { ok: true, value: [{ connectionId: 'connection', campaignId: '456' }] }; },
        async readCampaigns() { return { ok: true, value: campaignStatusOutputSchema.parse({ observedAt: 1000, complete: true,
            campaigns: [{ vendorCampaignId: '456', status: 'paused', disapprovalDescriptions: [] }] }) }; },
        ...overrides };
}

it('builds one bound stop request from acknowledged deployed campaigns', async () => {
    const targets = value({ result: await buildHaltTargets({ ...ports(), context, receipt }) });
    const digest = value({ result: digestArguments({ arguments: { adAccountId: '123', entityIds: ['456'], action: 'pause' } }) });
    expect(targets).toEqual([{ pluginId: 'meta-ads', request: { operationId: 'stop-operation', scope: context.scope,
        connectionId: 'connection', adAccountId: '123', entityIds: ['456'], action: 'pause', haltId: 'halt', haltEpoch: 2,
        pluginDigest: revision, bindingId: 'meta-ads.stop.v1', argumentsDigest: digest } }]);
});

it('groups several deployed campaigns into one deduplicated request per plugin', async () => {
    const targets = value({ result: await buildHaltTargets({ ...ports(), context, receipt,
        deployedCampaigns: async () => ({ ok: true, value: [{ connectionId: 'connection', campaignId: '456' },
            { connectionId: 'connection', campaignId: '789' }, { connectionId: 'connection', campaignId: '456' }] }) }) });
    expect(targets).toHaveLength(1);
    expect(targets[0]?.request.entityIds).toEqual(['456', '789']);
});

it('queues nothing when no campaign was deployed to the halted account', async () => {
    let read = false;
    const targets = value({ result: await buildHaltTargets({ ...ports(), context, receipt,
        deployedCampaigns: async () => ({ ok: true, value: [] }),
        async definitions() { read = true; return { ok: true, value: [] }; } }) });
    expect(targets).toEqual([]);
    expect(read).toBe(false);
});

it.each([
    { label: 'unknown connection', change: { listConnections: async () => ({ ok: true as const, value: [] }) }, message: 'not in this workspace' },
    { label: 'missing executable revision', change: { definitions: async () => ({ ok: true as const, value: [] }) }, message: 'revision unavailable' },
    { label: 'two connections for one plugin', change: { listConnections: async () => ({ ok: true as const, value: [{ connectionId: 'connection', pluginId: 'meta-ads' }, { connectionId: 'other', pluginId: 'meta-ads' }] }),
        deployedCampaigns: async () => ({ ok: true as const, value: [{ connectionId: 'connection', campaignId: '456' }, { connectionId: 'other', campaignId: '789' }] }) }, message: 'multiple stop connections' },
])('refuses $label instead of guessing a stop target', async ({ change, message }) => {
    expect(await buildHaltTargets({ ...ports(change), context, receipt })).toMatchObject({ ok: false, error: { message: expect.stringContaining(message) } });
});

it('verifies every stop target through the plugin read before a permit', async () => {
    let seen: unknown;
    const result = await verifyHaltTarget({ ...ports({ async readCampaigns(input) { seen = input; return ports().readCampaigns(input); } }), context,
        request: { operationId: 'stop', scope: context.scope, connectionId: 'connection', adAccountId: '123', entityIds: ['456'],
            action: 'pause', haltId: 'halt', haltEpoch: 2, pluginDigest: revision, bindingId: 'meta-ads.stop.v1', argumentsDigest: 'b'.repeat(64) } });
    expect(result).toEqual({ ok: true, value: undefined });
    expect(seen).toEqual({ context, pluginId: 'meta-ads', connection: { connectionId: 'connection', accountId: '123' }, campaignIds: ['456'] });
});

it.each([
    { label: 'incomplete', output: { observedAt: 1000, complete: false, campaigns: [] } },
    { label: 'unknown status', output: { observedAt: 1000, complete: true, campaigns: [{ vendorCampaignId: '456', status: 'unknown', disapprovalDescriptions: [] }] } },
    { label: 'fewer campaigns than requested', output: { observedAt: 1000, complete: true, campaigns: [] } },
])('refuses a $label remote stop target', async ({ output }) => {
    const result = await verifyHaltTarget({ ...ports({ readCampaigns: async () => ({ ok: true, value: output }) }), context,
        request: { operationId: 'stop', scope: context.scope, connectionId: 'connection', adAccountId: '123', entityIds: ['456'],
            action: 'pause', haltId: 'halt', haltEpoch: 2, pluginDigest: revision, bindingId: 'meta-ads.stop.v1', argumentsDigest: 'b'.repeat(64) } });
    expect(result).toMatchObject({ ok: false, error: { code: 'unavailable' } });
});

it('preserves a plugin read failure unchanged', async () => {
    const refused = { ok: false as const, error: { code: 'forbidden' as const, message: 'Foreign Meta campaign', retryable: false } };
    expect(await verifyHaltTarget({ ...ports({ readCampaigns: async () => refused }), context,
        request: { operationId: 'stop', scope: context.scope, connectionId: 'connection', adAccountId: '123', entityIds: ['456'],
            action: 'pause', haltId: 'halt', haltEpoch: 2, pluginDigest: revision, bindingId: 'meta-ads.stop.v1', argumentsDigest: 'b'.repeat(64) } })).toEqual(refused);
});
