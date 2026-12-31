import { expect, it, vi } from 'vitest';
import { encodeCampaignKey } from '@open-marketing/contracts';
import { createLeadsService, createMemoryLeadsRepo } from '@open-marketing/leads';
import { latestPaidTouch } from '../src/composition/forms.js';
import { leadEvidenceDefinitions } from '../src/om-tools/lead-evidence.js';
import type { CallContext } from '@open-marketing/contracts';
import type { MetricDay } from '@open-marketing/measure';
import { savedResultsDefinition } from '../src/om-tools/reporting.js';
import { adResults, adDays } from '../src/composition/ad-results.js';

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
    const readCohort = vi.fn(async () => ({ ok: true as const, value: { counts: [{ vendorCampaignId: 'remote-campaign', count: 2 }], unattributed: 5 } }));
    const result = await adResults({ context, query, repo: { readDays }, lookup, leads: { readCohort } });
    expect(readCohort).toHaveBeenCalledWith({ context, pluginId: query.pluginId, accountId: query.accountId, adId: 'ad-2',
        createdAt: { start: Date.parse(query.days.start), end: Date.parse(query.days.end) } }, undefined);
    expect(readDays).toHaveBeenCalledWith({ context, query: { pluginId: query.pluginId, connectionId: query.connectionId,
        accountId: query.accountId, days: query.days, grain: 'ad' } }, undefined);
    expect(lookup).toHaveBeenCalledWith({ context, pluginId: query.pluginId, accountId: query.accountId,
        vendorAdId: query.vendorAdId, vendorCampaignId: 'remote-campaign' }, undefined);
    expect(result).toMatchObject({ ok: true, value: { query, plan, verifiedLeads: 2, evidence: { grain: 'ad', adId: 'ad-2',
        campaign: { pluginId: query.pluginId, accountId: query.accountId, vendorCampaignId: 'remote-campaign' } }, rows: [{ day, metrics: { clicks: '15' } }] } });
    expect(JSON.stringify(result)).not.toMatch(/private vendor|ad-1|remote-group/);
});

it('links saved ad evidence to only its own new lead and rechecks it before qualification', async () => {
    const campaign = { pluginId: query.pluginId, accountId: query.accountId, vendorCampaignId: 'remote-campaign' };
    const encoded = encodeCampaignKey({ key: campaign });
    if (!encoded.ok) throw new Error('Invalid fixture campaign');
    let sequence = 0;
    const leads = createLeadsService({ repo: createMemoryLeadsRepo({}), ids: { next: () => 'id-' + ++sequence }, clock: { now: () => 200 } });
    const touch = { campaignId: encoded.value, touchId: 'touch', occurredAt: 100, eventId: 'event', linkId: null, clickIdentifiers: {} };
    const winning = { ...touch, adId: query.vendorAdId };
    for (const touches of [[{ ...touch, occurredAt: 110 }, winning], [winning]]) {
        const result = await leads.capture({ context, source: { kind: 'form', ref: 'form-' + sequence }, subjectId: 'subject',
            occurredAt: 150, attribution: latestPaidTouch({ touches }) });
        expect(result.ok).toBe(true);
    }
    const [list, qualify] = leadEvidenceDefinitions({ leads });
    const evidence = { grain: 'ad', campaign, adId: query.vendorAdId };
    const page = { limit: 10 };
    expect(await list.invoke({ context, input: { evidence: { grain: 'campaign', campaign }, page } }))
        .toMatchObject({ ok: true, value: { items: [{ adId: 'not known' }, { evidence }] } });
    expect(await list.invoke({ context, input: { evidence, page } }))
        .toMatchObject({ ok: true, value: { items: [{ leadId: 'id-3', revision: 1, evidence }], grain: 'ad' } });
    const input = { evidence, leadId: 'id-3', expectedRevision: 1 };
    for (const mismatch of [{ ...input, leadId: 'id-1' }, { ...input, evidence: { ...evidence, adId: 'other' } },
        { ...input, evidence: { ...evidence, campaign: { ...campaign, accountId: 'other' } } }]) {
        expect(await qualify.invoke({ context, operationId: 'deny', input: mismatch })).toMatchObject({ ok: false });
    }
    expect(await qualify.invoke({ context, operationId: 'qualify', input })).toMatchObject({ ok: true, value: { stage: 'qualified', evidence } });
});

it('leaves a requested ad without saved rows unknown', async () => {
    const result = await adResults({ context, query, repo: { async readDays() { return { ok: true, value: [] }; } },
        async lookup() { throw new Error('No observed ad'); } });
    expect(result).toMatchObject({ ok: true, value: { evidence: 'not known', rows: [] } });
});

it('compares observed ad days without requiring the winning ID in advance', async () => {
    const { pluginId, accountId, connectionId, days } = query;
    const tool = savedResultsDefinition({ reporting: {
        async enqueue() { throw new Error('Read only'); },
        async results() { throw new Error('Ad grain required'); },
        adDays: input => adDays({ ...input, repo: { async readDays() { return { ok: true, value: [partition] }; } } }),
    } });
    const result = await tool.invoke({ context, input: { query: { pluginId, connectionId, accountId, days, grain: 'ad' } } });
    expect(result).toMatchObject({ ok: true, value: { rows: [
        { evidence: { adId: 'ad-1' }, metrics: { clicks: '15' } }, { evidence: { adId: 'ad-2' } },
    ], nextOffset: null } });
    expect(JSON.stringify(result)).not.toContain('private vendor');
});
