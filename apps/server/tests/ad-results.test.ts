import { leadEditDefinitions } from '../src/om-tools/lead-edit.js';
import { leadTagDefinitions } from '../src/om-tools/lead-tags.js';
import { expect, it, vi } from 'vitest';
import { encodeCampaignKey } from '@open-marketing/contracts';
import { createLeadsService, createMemoryLeadsRepo } from '@open-marketing/leads';
import { latestPaidTouch } from '../src/composition/forms.js';
import { leadEvidenceDefinitions } from '../src/om-tools/lead-evidence.js';
import type { CallContext } from '@open-marketing/contracts';
import type { MetricDay, MetricsRepoPort } from '@open-marketing/measure';
import { fitsToolOutput } from '../src/om-tool-schema.js';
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
    expect(await qualify.invoke({ context, input })).toMatchObject({ error: { code: 'invalid_input' } });
    expect(await qualify.invoke({ context, input: { ...input, createdAt: { start: 0, end: 200 } }, operationId: 'outside' }))
        .toMatchObject({ error: { code: 'forbidden' } });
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
    const tool = comparisonTool({ async readDays() { return { ok: true, value: [partition] }; } });
    const result = await tool.invoke({ context, input: { query: { pluginId, connectionId, accountId, days, grain: 'ad' } } });
    expect(result).toMatchObject({ ok: true, value: { rows: [
        { evidence: { adId: 'ad-1' }, metrics: { clicks: '15' } }, { evidence: { adId: 'ad-2' } },
    ], nextOffset: null } });
    expect(JSON.stringify(result)).not.toContain('private vendor');
});

const range = { pluginId: query.pluginId, connectionId: query.connectionId, accountId: query.accountId,
    grain: 'ad', days: { start: day, end: '2026-10-03' } };

function comparisonTool(repo: Pick<MetricsRepoPort, 'readDays'>) {
    return savedResultsDefinition({ reporting: {
        async enqueue() { throw new Error('Read only'); },
        async results() { throw new Error('Ad grain required'); },
        adDays: input => adDays({ ...input, repo }),
    } });
}

function observations({ date, count, currency = 'USD' }: { date: string; count: number; currency?: string }): MetricDay {
    const rows = Array.from({ length: count }, (_, index) => ({ day: date,
        entity: { ...batch.rows[0].entity, vendorAdId: 'ad-' + index },
        metrics: { clicks: '2', spend: '9007199254740993', vendorConversionValue: '1', impressions: '0' } }));
    return { ...partition, day: date, batch: { ...batch, days: range.days, currency, rows } };
}

it('totals all saved days before paging and preserves unknown, unsupported and exact cells', async () => {
    const first = observations({ date: day, count: 20 });
    const second = observations({ date: query.days.end, count: 2 });
    first.batch.rows[0].metrics.clicks = null;
    delete second.batch.rows[0].metrics.spend;
    const tool = comparisonTool({ async readDays() { return { ok: true, value: [first, second] }; } });
    const result = await tool.invoke({ context, input: { query: range } });
    expect(result).toMatchObject({ ok: true, value: { nextOffset: 20, totals: expect.arrayContaining([
        expect.objectContaining({ evidence: expect.objectContaining({ adId: 'ad-0' }),
            metrics: { clicks: null, spend: null, vendorConversionValue: '2', impressions: '0' } }),
        expect.objectContaining({ currency: 'USD', metrics: { clicks: '4', spend: '18014398509481986', vendorConversionValue: '2', impressions: '0' } }),
    ]) } });
    expect(result.ok && result.value).toHaveProperty('totals.length', 20);
    expect(JSON.stringify(result)).not.toMatch(/private vendor|verifiedLeads/);
});

it('keeps counts but withholds monetary totals across currencies', async () => {
    const tool = comparisonTool({ async readDays() { return { ok: true, value: [
        observations({ date: day, count: 1 }), observations({ date: query.days.end, count: 1, currency: 'EUR' }),
    ] }; } });
    expect(await tool.invoke({ context, input: { query: range } })).toMatchObject({ ok: true, value: {
        totals: [{ currency: null, metrics: { clicks: '4', spend: null, vendorConversionValue: null } }],
    } });
});

it('reads past the repository limit and accepts the emitted offset of 5000', async () => {
    const tool = comparisonTool({ async readDays({ query: { days } }) {
        if (days.start === day && days.end === range.days.end)
            return { ok: false, error: { code: 'limit_exceeded', message: 'Reporting read exceeds 5000 rows', retryable: false } };
        return { ok: true, value: [observations({ date: days.start, count: days.start === day ? 5000 : 1 })] };
    } });
    const page = await tool.invoke({ context, input: { query: { ...range, offset: 4980 } } });
    expect(page).toMatchObject({ ok: true, value: { nextOffset: 5000 } });
    const offset = page.ok && (page.value as { nextOffset: number }).nextOffset;
    expect(await tool.invoke({ context, input: { query: { ...range, offset } } })).toMatchObject({
        ok: true, value: { nextOffset: null, rows: [{ day: query.days.end }] },
    });
    const first = await tool.invoke({ context, input: { query: range } });
    expect(first.ok && first.value).toHaveProperty('totals.0.metrics.clicks', '4');
    if (!first.ok) throw new Error('Expected saved totals');
    expect(fitsToolOutput(first)).toBe(true);
    const { nextTotalsOffset, totals } = first.value as { nextTotalsOffset: number; totals: object[] };
    expect(nextTotalsOffset).toBe(totals.length);
    const more = await tool.invoke({ context, input: { query: { ...range, totalsOffset: nextTotalsOffset } } });
    expect(more.ok && more.value).toHaveProperty('totals.0.evidence.adId', 'ad-' + totals.length);
});

it('accepts large daily offsets only for account-wide ad reads', async () => {
    const tool = comparisonTool({ async readDays() { return { ok: true, value: [] }; } });
    expect(await tool.invoke({ context, input: { query: { ...range, offset: 5000 } } })).toMatchObject({ ok: true, value: { rows: [], nextOffset: null } });
    for (const invalid of [{ offset: 0, totalsOffset: 1 }, { totalsOffset: -1 }, { offset: -1 }, { offset: 0.5 }, { offset: 1, grain: undefined }, { offset: 1, vendorAdId: 'ad-1' }])
        expect(await tool.invoke({ context, input: { query: { ...range, ...invalid } } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
});

it('compares ten ads over 31 days in one response while retaining the first daily page', async () => {
    const days = { start: day, end: '2026-11-01' };
    const value: MetricDay[] = [];
    for (let index = 1; index <= 31; index++) {
        const date = '2026-10-' + String(index).padStart(2, '0');
        const observation = observations({ date, count: 10 });
        observation.batch.days = days;
        value.push(observation);
    }
    const readDays = vi.fn(async () => ({ ok: true as const, value }));
    const result = await comparisonTool({ readDays }).invoke({ context, input: { query: { ...range, days } } });
    expect(readDays).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ ok: true, value: { nextOffset: 20, nextTotalsOffset: null,
        totals: Array.from({ length: 10 }, (_, index) => ({ evidence: { adId: 'ad-' + index }, metrics: { clicks: '62' } })) } });
    expect(result.ok && result.value).toHaveProperty('rows.length', 20);
    expect(result.ok && fitsToolOutput(result)).toBe(true);
});

it('uses the saved lead identity for tag replay and deletion review after a rename', async () => {
    let sequence = 0;
    const leads = createLeadsService({ repo: createMemoryLeadsRepo({}), ids: { next: () => 'lead-' + ++sequence }, clock: { now: () => 200 } });
    const captured = await leads.capture({ context, source: { kind: 'manual', ref: 'enquiry' }, subjectId: 'subject', occurredAt: 100,
        manual: { name: 'Lee', source: 'Expo', consent: 'unknown' },
        attribution: { campaign: null, touchId: null, touchedAt: null, modelVersion: 'last_paid_touch_30d.v1' } });
    if (!captured.ok) throw new Error(captured.error.message);
    const { leadId } = captured.value;
    const [rename, remove] = leadEditDefinitions({ leads }, {});
    const [add, , undo] = leadTagDefinitions({ leads });
    const input = { leadIds: [leadId], tag: 'Hot & new' };
    expect(await add.invoke({ context, input })).toMatchObject({ error: { code: 'invalid_input' } });
    expect(await add.invoke({ context, input, operationId: 'label' })).toMatchObject({ value: { href: '#activity?tab=leads&tag=Hot+%26+new' } });
    expect(await undo.invoke({ context, input: { changeId: 'label' }, operationId: 'reverse' })).toMatchObject({ ok: true });
    expect(await rename.invoke({ context, input: { leadId, name: 'Lee Smith' } })).toMatchObject({ ok: true });
    const request = { context, input: { leadId } };
    expect(remove.policy).toBe('destructive');
    expect(await remove.prepareReview?.(request)).toMatchObject({ value: { reviewFacts: expect.arrayContaining([{ label: 'Name', value: 'Lee Smith' }]) } });
    expect(await remove.invoke(request)).toEqual({ ok: true, value: { leadId, deleted: true } });
    expect(await remove.prepareReview?.(request)).toMatchObject({ ok: false });
});
