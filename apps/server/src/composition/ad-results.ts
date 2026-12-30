import { z } from 'zod';
import { callContextSchema, idSchema, metricBatchSchema, metricValuesSchema, parseBoundary,
    type CallContext, type CallOptions, type Outcome } from '@open-marketing/contracts';
import { campaignResultsQuerySchema, type MetricDay, type MetricsRepoPort } from '@open-marketing/measure';
import { adPlanSchema, type AdPlanLookup } from './ad-results-store.js';
export { readAdPlan } from './ad-results-store.js';
import { localFailure } from './local-auth.js';

export const adResultsQuerySchema = campaignResultsQuerySchema.extend({ vendorAdId: idSchema.describe("Exact ad identifier assigned by the ad platform.") });
type AdResultsQuery = z.infer<typeof adResultsQuerySchema>;
const rowSchema = z.strictObject({ day: z.iso.date(), metrics: metricValuesSchema,
    currency: metricBatchSchema.shape.currency, timezone: metricBatchSchema.shape.timezone,
    complete: z.boolean(), freshness: metricBatchSchema.shape.freshness, finality: metricBatchSchema.shape.finality });
export const adResultsSchema = z.strictObject({
    query: adResultsQuerySchema, plan: adPlanSchema, rows: rowSchema.array().max(31),
});
type AdResults = z.infer<typeof adResultsSchema>;

/** Join normalized ad-day rows to immutable creation evidence at read time. Old observations
 * inherit the same link on read. Missing linkage is explicit and no result includes a vendor body. */
export async function adResults(required: { context: CallContext; query: AdResultsQuery; repo: Pick<MetricsRepoPort, 'readDays'>;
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
    return parseBoundary({ schema: adResultsSchema, input: { query, plan: plan.value, rows } });
}

function projectRows(required: Pick<AdResultsQuery, 'pluginId' | 'accountId' | 'vendorAdId' | 'days'>
    & { partitions: readonly MetricDay[] }) {
    const campaignIds = new Set<string>();
    const rows: AdResults['rows'] = [];
    for (const { day, batch } of required.partitions) {
        if (!matchesAccount({ ...required, day, batch })) continue;
        const { currency, timezone, complete, freshness, finality } = batch;
        for (const { entity, metrics, day: metricDay } of batch.rows) {
            if (entity.grain !== 'ad' || entity.vendorAdId !== required.vendorAdId || metricDay !== day) continue;
            campaignIds.add(entity.vendorCampaignId);
            rows.push({ day, metrics, currency, timezone, complete, freshness, finality });
        }
    }
    return { rows, campaignIds: [...campaignIds] };
}

function matchesAccount(required: Pick<AdResultsQuery, 'pluginId' | 'accountId' | 'days'>
    & { day: string; batch: z.infer<typeof metricBatchSchema> }): boolean {
    const { batch, day, days, pluginId, accountId } = required;
    return batch.grain === 'ad' && batch.pluginId === pluginId && batch.accountId === accountId
        && day >= days.start && day < days.end;
}
