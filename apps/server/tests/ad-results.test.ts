import { expect, it, vi } from 'vitest';
import type { CallContext } from '@open-marketing/contracts';
import type { MetricDay } from '@open-marketing/measure';
import { adResults } from '../src/composition/ad-results.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' },
    principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace' };
const query = { pluginId: 'fixture-ads', connectionId: 'connection', accountId: 'account',
    vendorAdId: 'ad-2', days: { start: '2026-10-01', end: '2026-10-02' } };
const day = query.days.start;
const batch = {
    schema: 'report.metrics.v1' as const, ...query, grain: 'ad' as const, currency: 'USD', timezone: 'UTC',
    mapping: { pluginId: query.pluginId, version: 'fixture', grains: { ad: { clicks: { vendorField: 'clicks', meaning: 'All clicks' } } } },
    rows: ['ad-1', 'ad-2'].map(vendorAdId => ({ day, entity: { grain: 'ad' as const,
        vendorCampaignId: 'remote-campaign', vendorAdGroupId: 'remote-group', vendorAdId },
        metrics: { clicks: '15' }, rawPayload: 'private vendor payload' })),
    retrievedAt: 1, dataThrough: 1, complete: true, freshness: 'fresh' as const, finality: 'final' as const,
    restated: false, rawPayload: 'private vendor batch',
};
const partition: MetricDay = { day, syncId: 'sync', previousSyncId: null, batch };

it('looks up the creating plan for the requested ad and projects only normalized metric cells', async () => {
    const readDays = vi.fn(async () => ({ ok: true as const, value: [partition] }));
    const plan = { campaignId: 'saved-plan', deploymentOperationId: 'deploy-1' };
    const lookup = vi.fn(async () => ({ ok: true as const, value: plan }));
    const result = await adResults({ context, query, repo: { readDays }, lookup });
    expect(readDays).toHaveBeenCalledWith({ context, query: { pluginId: query.pluginId, connectionId: query.connectionId,
        accountId: query.accountId, days: query.days, grain: 'ad' } }, undefined);
    expect(lookup).toHaveBeenCalledWith({ context, pluginId: query.pluginId, accountId: query.accountId,
        vendorAdId: query.vendorAdId, vendorCampaignId: 'remote-campaign' }, undefined);
    expect(result).toMatchObject({ ok: true, value: { query, plan, rows: [{ day, metrics: { clicks: '15' } }] } });
    expect(JSON.stringify(result)).not.toMatch(/private vendor|ad-1|remote-group/);
});
