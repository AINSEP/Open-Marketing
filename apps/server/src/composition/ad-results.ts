import { z } from 'zod';
import { callContextSchema, idSchema, timeWindowSchema, metricBatchSchema, metricValuesSchema, parseBoundary,
    type CallContext, type CallOptions, type Outcome } from '@open-marketing/contracts';
import type { LeadsService } from '@open-marketing/leads';
import { reportingDayStart } from './local-calendar.js';
import { campaignResultsQuerySchema, leadEvidenceSelection, type CampaignResultsQuery, type MetricDay, type MetricsRepoPort } from '@open-marketing/measure';
import { adPlanSchema, type AdPlanLookup } from './ad-results-store.js';
export { readAdPlan } from './ad-results-store.js';
import { toolOutputMaxBytes } from '../om-tool-schema.js';
import { localFailure } from './local-auth.js';

export const adResultsQuerySchema = campaignResultsQuerySchema.extend({ vendorAdId: idSchema.describe("Exact ad identifier assigned by the ad platform.") });
type AdResultsQuery = z.infer<typeof adResultsQuerySchema>;
const rowSchema = z.strictObject({ day: z.iso.date(), metrics: metricValuesSchema,
    currency: metricBatchSchema.shape.currency, timezone: metricBatchSchema.shape.timezone,
    complete: z.boolean(), freshness: metricBatchSchema.shape.freshness, finality: metricBatchSchema.shape.finality });
export const adResultsSchema = z.strictObject({
    evidence: z.union([leadEvidenceSelection.options[1], z.literal('not known')]),
    leadWindow: timeWindowSchema.optional(), verifiedLeads: z.number().int().nonnegative().nullable(),
    query: adResultsQuerySchema, plan: adPlanSchema, rows: rowSchema.array().max(31),
});
// Up to 31 days of 5,000 rows can contribute to a sum of 38-digit daily cells.
const totalMetrics = z.partialRecord(metricValuesSchema.keyof(), z.string().regex(/^(0|[1-9]\d{0,43})$/).nullable());
const totalSchema = z.strictObject({ evidence: leadEvidenceSelection.options[1], metrics: totalMetrics,
    currency: metricBatchSchema.shape.currency.nullable() });
export const adDaysSchema = z.strictObject({
    nextTotalsOffset: z.number().int().positive().nullable().optional(),
    totals: totalSchema.array().max(31 * 5000).optional(),
    rows: rowSchema.extend({ evidence: leadEvidenceSelection.options[1] }).array().max(20),
    nextOffset: z.number().int().positive().nullable(),
});
type AdResults = z.infer<typeof adResultsSchema>;

/** Join normalized ad-day rows to immutable creation evidence at read time. Old observations
 * inherit the same link on read. Missing linkage is explicit and no result includes a vendor body. */
export async function adResults(required: { context: CallContext; query: AdResultsQuery; repo: Pick<MetricsRepoPort, 'readDays'>;
    leads?: Pick<LeadsService, 'readCohort'>;
    lookup(input: AdPlanLookup, options?: CallOptions): Promise<Outcome<AdResults['plan']>> }, options?: CallOptions): Promise<Outcome<AdResults>> {
    const parsed = parseBoundary({ schema: z.strictObject({ context: callContextSchema, query: adResultsQuerySchema }),
        input: { context: required.context, query: required.query } });
    if (!parsed.ok) return parsed;
    const { context, query } = parsed.value;
    const { vendorAdId, ...account } = query;
    const read = await readAdDays({ context, query: account, repo: required.repo }, options);
    if (!read.ok) return read;
    const { rows, campaignIds } = projectRows({ ...account, vendorAdId, partitions: read.value });
    if (campaignIds.length > 1 || new Set(rows.map(row => row.day)).size !== rows.length)
        return localFailure({ code: 'conflict', message: 'Saved observations disagree on the requested ad' });
    const [vendorCampaignId] = campaignIds;
    const plan = vendorCampaignId
        ? await required.lookup({ context, pluginId: account.pluginId, accountId: account.accountId, vendorAdId, vendorCampaignId }, options)
        : { ok: true as const, value: null };
    if (!plan.ok) return plan;
    const campaign = { pluginId: account.pluginId, accountId: account.accountId, vendorCampaignId };
    const evidence = vendorCampaignId ? { grain: 'ad', campaign, adId: vendorAdId } : 'not known';
    const cohort = await adCohort({ ...required, rows, vendorCampaignId }, options);
    return parseBoundary({ schema: adResultsSchema, input: { query, plan: plan.value, rows, evidence, ...cohort } });
}

async function adCohort({ context, query, rows, leads, vendorCampaignId }: {
    context: CallContext; query: AdResultsQuery; rows: AdResults['rows']; vendorCampaignId?: string;
    leads?: Pick<LeadsService, 'readCohort'>;
}, options?: CallOptions) {
    const timezone = rows[0]?.timezone;
    if (!timezone || !vendorCampaignId || rows.some(row => row.timezone !== timezone)) return { verifiedLeads: null };
    const start = reportingDayStart({ day: query.days.start, timezone });
    const end = reportingDayStart({ day: query.days.end, timezone });
    if (start === null || end === null) return { verifiedLeads: null };
    const leadWindow = { start, end };
    const read = await leads?.readCohort({ context, pluginId: query.pluginId, accountId: query.accountId,
        adId: query.vendorAdId, createdAt: leadWindow }, options);
    if (!read?.ok) return { leadWindow, verifiedLeads: null };
    const match = read.value.counts.find(row => row.vendorCampaignId === vendorCampaignId);
    return { leadWindow, verifiedLeads: match?.count ?? 0 };
}

type AdRead = { context: CallContext; query: CampaignResultsQuery; repo: Pick<MetricsRepoPort, 'readDays'> };

/** Both adapters cap a read at 5,000 rows. Retry only oversized ranges in
 * disjoint calendar intervals, preserving day order and single-day failures. */
async function readAdDays(required: AdRead, options?: CallOptions): Promise<Outcome<readonly MetricDay[]>> {
    const { context, query, repo } = required;
    const result = await repo.readDays({ context, query: { ...query, grain: 'ad' } }, options);
    if (result.ok || result.error.code !== 'limit_exceeded') return result;
    const { start, end } = query.days;
    const days = (Date.parse(end) - Date.parse(start)) / 86400000;
    if (!(days > 1)) return result;
    const middle = new Date(Date.parse(start) + Math.floor(days / 2) * 86400000).toISOString().slice(0, 10);
    const left = await readAdDays({ context, repo, query: { ...query, days: { start, end: middle } } }, options);
    if (!left.ok) return left;
    const right = await readAdDays({ context, repo, query: { ...query, days: { start: middle, end } } }, options);
    return right.ok ? { ok: true, value: [...left.value, ...right.value] } : right;
}

type AdDay = z.infer<typeof adDaysSchema>['rows'][number];
type AdTotal = z.infer<typeof totalSchema>;
const metricNames = metricValuesSchema.keyof().options;

/** Keep unsupported cells absent. A gap on either side makes a supported total unknown. */
function addDay(total: AdTotal, row: AdDay) {
    if (total.currency !== row.currency) total.currency = null;
    for (const name of metricNames) {
        const left = total.metrics[name], right = row.metrics[name];
        if (left === undefined && right === undefined) continue;
        const mixed = total.currency === null && (name === 'spend' || name === 'vendorConversionValue');
        total.metrics[name] = mixed || left == null || right == null ? null : (BigInt(left) + BigInt(right)).toString();
    }
}

function adTotals({ rows }: { rows: AdDay[] }) {
    const totals = new Map<string, AdTotal>();
    for (const row of rows) {
        const { evidence, metrics, currency } = row;
        const key = JSON.stringify([evidence.campaign.vendorCampaignId, evidence.adId]);
        const total = totals.get(key);
        if (total) addDay(total, row);
        else totals.set(key, { evidence, metrics: { ...metrics }, currency });
    }
    return [...totals.values()];
}

/** Compare all observed ads on the first page. Later offsets request daily detail only. */
export async function adDays(required: AdRead & { offset: number; totalsOffset?: number }, options?: CallOptions): Promise<Outcome<z.infer<typeof adDaysSchema>>> {
    const { query, offset } = required;
    const read = await readAdDays(required, options);
    if (!read.ok) return read;
    const all = observedRows({ ...query, partitions: read.value });
    // Reserve room for the optional sync problem (three escaped 256-character IDs) and page metadata.
    const budget = toolOutputMaxBytes - 6000;
    // Leave space for at least one total even with maximally escaped evidence IDs.
    const detail = pageWithinBudget({ items: all.slice(offset, offset + 20), budget: budget - 8000 });
    const rows = detail.items;
    const nextOffset = offset + rows.length < all.length ? offset + rows.length : null;
    if (offset > 0) return parseBoundary({ schema: adDaysSchema, input: { rows, nextOffset } });
    const start = required.totalsOffset ?? 0;
    const allTotals = adTotals({ rows: all });
    const totals = pageWithinBudget({ items: allTotals, start, budget: detail.remaining + 8000 }).items;
    const nextTotalsOffset = start + totals.length < allTotals.length ? start + totals.length : null;
    return parseBoundary({ schema: adDaysSchema, input: { rows, nextOffset, totals, nextTotalsOffset } });
}

function pageWithinBudget<T extends object>({ items, start = 0, budget }: { items: T[]; start?: number; budget: number }) {
    let end = start;
    while (end < items.length) {
        const size = Buffer.byteLength(JSON.stringify(items[end])) + 1;
        if (size > budget) break;
        budget -= size;
        end++;
    }
    return { items: items.slice(start, end), remaining: budget };
}

function projectRows(required: Pick<AdResultsQuery, 'pluginId' | 'accountId' | 'vendorAdId' | 'days'>
    & { partitions: readonly MetricDay[] }) {
    const matching = observedRows(required).filter(row => row.evidence.adId === required.vendorAdId);
    const campaignIds = new Set(matching.map(row => row.evidence.campaign.vendorCampaignId));
    return { rows: matching.map(({ evidence: _evidence, ...row }) => row), campaignIds: [...campaignIds] };
}

function observedRows(required: Pick<AdResultsQuery, 'pluginId' | 'accountId' | 'days'> & { partitions: readonly MetricDay[] }) {
    const rows: z.infer<typeof adDaysSchema>['rows'] = [];
    for (const { day, batch } of required.partitions) {
        if (!matchesAccount({ ...required, day, batch })) continue;
        const { pluginId, accountId, currency, timezone, complete, freshness, finality } = batch;
        for (const { entity, metrics, day: metricDay } of batch.rows) {
            if (entity.grain !== 'ad' || metricDay !== day) continue;
            const campaign = { pluginId, accountId, vendorCampaignId: entity.vendorCampaignId };
            rows.push({ day, metrics, currency, timezone, complete, freshness, finality, evidence: { grain: 'ad', campaign, adId: entity.vendorAdId } });
        }
    }
    return rows;
}

function matchesAccount(required: Pick<AdResultsQuery, 'pluginId' | 'accountId' | 'days'>
    & { day: string; batch: z.infer<typeof metricBatchSchema> }): boolean {
    const { batch, day, days, pluginId, accountId } = required;
    return batch.grain === 'ad' && batch.pluginId === pluginId && batch.accountId === accountId
        && day >= days.start && day < days.end;
}
