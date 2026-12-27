import { expect, it } from 'vitest';
import type { CallContext } from '@open-marketing/contracts';
import { pauseSentCampaign, type CampaignPausePorts } from '../src/composition/campaign-pause.js';
import { campaignPauseDefinitions } from '../src/om-tools/campaigns.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
    principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace' };
type PauseCall = Parameters<CampaignPausePorts['pause']>[0];

function ports(overrides: Partial<CampaignPausePorts> & { calls?: PauseCall[]; configured?: 'paused' | 'active' } = {}): CampaignPausePorts {
    const { calls = [], configured = 'paused', ...rest } = overrides;
    return {
        async listConnections() { return { ok: true, value: [{ connectionId: 'connection', pluginId: 'meta-ads' }] }; },
        async deployedCampaign() { return { ok: true, value: [{ connectionId: 'connection', accountId: '123', campaignId: '903' }] }; },
        async pause(input) { calls.push(input); return { ok: true, value: { status: configured === 'paused' ? 'observed' : 'unknown', configured } }; },
        ...rest };
}

it('pauses the remote campaign a sent campaign deployed, through the owning plugin', async () => {
    const calls: PauseCall[] = [];
    expect(await pauseSentCampaign({ ...ports({ calls }), context, campaignId: 'campaign-1', operationId: 'pause-1' }))
        .toEqual({ ok: true, value: { campaignId: 'campaign-1', status: 'paused', remoteCampaigns: 1 } });
    expect(calls).toEqual([{ context, pluginId: 'meta-ads', connection: { connectionId: 'connection', accountId: '123' }, entityId: '903', operationId: 'pause-1:0' }]);
});

it('reports an unconfirmed pause instead of claiming the campaign paused', async () => {
    expect(await pauseSentCampaign({ ...ports({ configured: 'active' }), context, campaignId: 'campaign-1', operationId: 'pause-1' }))
        .toEqual({ ok: true, value: { campaignId: 'campaign-1', status: 'unknown', remoteCampaigns: 1 } });
});

it('refuses a campaign that was never sent, and a connection outside the workspace, before any vendor call', async () => {
    const calls: PauseCall[] = [];
    const unsent = ports({ calls, async deployedCampaign() { return { ok: true, value: [] }; } });
    expect(await pauseSentCampaign({ ...unsent, context, campaignId: 'campaign-1', operationId: 'pause-1' })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    const foreign = ports({ calls, async listConnections() { return { ok: true, value: [] }; } });
    expect(await pauseSentCampaign({ ...foreign, context, campaignId: 'campaign-1', operationId: 'pause-1' })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(calls).toEqual([]);
});

it('passes a failed vendor call through without a second attempt', async () => {
    let attempts = 0;
    const failing = ports({ async pause() { attempts += 1; return { ok: false, error: { code: 'unavailable', message: 'Pause result unknown', retryable: false } }; } });
    expect(await pauseSentCampaign({ ...failing, context, campaignId: 'campaign-1', operationId: 'pause-1' })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(attempts).toBe(1);
});

it('offers om_campaign_pause as a spend-reducing stop with no approval card', async () => {
    const callers: CallContext['principal'][] = [];
    const services = { async campaignPause(input: { context: CallContext }) { callers.push(input.context.principal); return { ok: true as const, value: { campaignId: 'campaign-1', status: 'paused' as const, remoteCampaigns: 1 } }; } };
    const agentContext: CallContext = { ...context, runId: 'run', principal: { kind: 'agent', agentInstanceId: 'agent', runId: 'run' } };
    const [owner] = campaignPauseDefinitions({ services });
    expect(owner).toMatchObject({ name: 'om_campaign_pause', policy: 'write', sideEffects: 'external-stop', requiresOwnerIntent: true });
    expect(owner?.exactApproval).toBeUndefined();
    expect(owner?.prepareReview).toBeUndefined();
    expect(await owner!.invoke({ context: agentContext, input: { campaignId: 'campaign-1' }, operationId: 'pause-1' }))
        .toEqual({ ok: true, value: { campaignId: 'campaign-1', status: 'paused', remoteCampaigns: 1 } });
    // The pause service reads the workspace's connections, so it runs under the workspace owner.
    expect(callers).toEqual([{ kind: 'owner', ownerId: 'owner' }]);
    expect(campaignPauseDefinitions({ services: {} })).toEqual([]);
});
