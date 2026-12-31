import { z } from 'zod';
import { callContextSchema, idSchema, timeWindowSchema, metricBatchSchema, metricValuesSchema, parseBoundary,
    type CallContext, type CallOptions, type Outcome } from '@open-marketing/contracts';
import type { LeadsService } from '@open-marketing/leads';
import { reportingDayStart } from './local-calendar.js';
import { campaignResultsQuerySchema, leadEvidenceSelection, type MetricDay, type MetricsRepoPort } from '@open-marketing/measure';
import { adPlanSchema, type AdPlanLookup } from './ad-results-store.js';
export { readAdPlan } from './ad-results-store.js';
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
export const adDaysSchema = z.strictObject({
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
    const read = await required.repo.readDays({ context, query: { ...account, grain: 'ad' } }, options);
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

/** Compare saved ad days without loading plans or querying leads once per ad. */
export async function adDays(required: { context: CallContext; query: z.infer<typeof campaignResultsQuerySchema>;
    offset: number; repo: Pick<MetricsRepoPort, 'readDays'> }, options?: CallOptions): Promise<Outcome<z.infer<typeof adDaysSchema>>> {
    const { context, query, offset } = required;
    const read = await required.repo.readDays({ context, query: { ...query, grain: 'ad' } }, options);
    if (!read.ok) return read;
    const all = observedRows({ ...query, partitions: read.value });
    const rows = all.slice(offset, offset + 20);
    const nextOffset = offset + rows.length < all.length ? offset + rows.length : null;
    return parseBoundary({ schema: adDaysSchema, input: { rows, nextOffset } });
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
