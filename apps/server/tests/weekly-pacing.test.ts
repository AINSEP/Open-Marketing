import { expect, it, vi } from 'vitest';
import type { CallContext } from '@open-marketing/contracts';
import type { MetricDay, MetricsRepoPort } from '@open-marketing/measure';
import { alertCandidates } from '../src/alerts/rules.js';
import { readWeeklyPacing } from '../src/alerts/weekly-pacing.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' },
    principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace', runId: 'run' };
const now = Date.parse('2026-10-01T12:00:00Z');
const accounts = ['one', 'two'].map(externalAccountId => ({ pluginId: 'fixture', connectionId: 'connection', externalAccountId }));
const days = ['2026-09-28', '2026-09-29', '2026-09-30', '2026-10-01'];

function partition({ day, end, accountId, spend, currency = 'USD' }: {
    day: string; end: string; accountId: string; spend: string | null; currency?: string;
}): MetricDay {
    return { day, syncId: 'sync', previousSyncId: null, batch: {
        schema: 'report.metrics.v1', pluginId: 'fixture', connectionId: 'connection', accountId, currency,
        timezone: 'UTC', grain: 'account', days: { start: day, end },
        mapping: { pluginId: 'fixture', version: 'v1', grains: { account: { spend: { vendorField: 'cost', meaning: 'Account cost' } } } },
        retrievedAt: now - 1000, dataThrough: Date.parse(end), complete: true, freshness: 'fresh', finality: 'provisional', restated: false,
        rows: [{ day, entity: { grain: 'account' }, metrics: { spend } }],
    } };
}

function fixture({ missing = false, currency = 'USD', spend = '11500000' }: {
    missing?: boolean; currency?: string; spend?: string;
} = {}) {
    const readDays: MetricsRepoPort['readDays'] = async ({ query }) => {
        const partitions = days.slice(0, 3).map((day, index) => partition({ day, end: days[index + 1]!, accountId: query.accountId,
            currency: query.accountId === 'one' ? 'USD' : currency, spend: query.accountId === 'one' ? spend : '5000000' }));
        return { ok: true, value: missing && query.accountId === 'two' ? partitions.slice(0, -1) : partitions };
    };
    return { context, now, accounts, timezone: 'UTC', cap: { minorUnits: 10000, currency: 'USD' }, readDays, refresh: vi.fn() };
}

it('uses reported account totals and keeps one notice identity through the workspace week', async () => {
    const first = await readWeeklyPacing(fixture());
    const replay = await readWeeklyPacing(fixture({ spend: '12000000' }));
    const base = { now, pendingCards: [], statuses: [], pacing: [] };
    const notice = alertCandidates({ ...base, weeklyPacing: first });
    expect(notice).toEqual({ ok: true, value: [{ kind: 'weekly_pacing', weekStart: '2026-09-28', currency: 'USD',
        spendMicros: '49500000', capMicros: '100000000', dedupKey: expect.any(String) }] });
    const dedupKey = notice.ok ? notice.value[0]?.dedupKey : undefined;
    expect(alertCandidates({ ...base, weeklyPacing: replay })).toMatchObject({ ok: true,
        value: [{ dedupKey, spendMicros: '51000000' }] });
});

it('requires a cap, comparable spend and completed partitions for every joined account', async () => {
    const missing = fixture({ missing: true });
    expect(await readWeeklyPacing(missing)).toBeUndefined();
    expect(missing.refresh).toHaveBeenCalledWith({ account: accounts[1], days: { start: days[0], end: days[3] } }, undefined);
    expect(await readWeeklyPacing(fixture({ currency: 'EUR' }))).toBeUndefined();
    const noCap = { ...fixture(), cap: undefined, readDays: vi.fn() };
    expect(await readWeeklyPacing(noCap)).toBeUndefined();
    expect(noCap.readDays).not.toHaveBeenCalled();
});

it('uses a strict ten-percent threshold and only warns before reaching the cap', async () => {
    const base = { now, pendingCards: [], statuses: [], pacing: [] };
    const weeklyPacing = await readWeeklyPacing(fixture());
    expect(weeklyPacing).toBeDefined();
    expect(alertCandidates({ ...base, weeklyPacing: { ...weeklyPacing!, spendMicros: '47142857' } })).toEqual({ ok: true, value: [] });
    expect(alertCandidates({ ...base, weeklyPacing: { ...weeklyPacing!, spendMicros: '100000000' } })).toEqual({ ok: true, value: [] });
});

it('stays quiet once today’s reported spend has passed the cap', async () => {
    const sources = fixture();
    const openDay = partition({ day: days[3]!, end: '2026-10-02', accountId: 'one', spend: '90000000' });
    const today: MetricDay = { ...openDay, batch: { ...openDay.batch, dataThrough: now - 2000, complete: false } };
    const readDays: MetricsRepoPort['readDays'] = async (required, options) => required.query.days.start !== days[3] ? sources.readDays(required, options)
        : { ok: true, value: required.query.accountId === 'one' ? [today] : [] };
    expect(await readWeeklyPacing({ ...sources, readDays })).toBeUndefined();
});
