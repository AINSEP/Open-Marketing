import { z } from 'zod';
import { callContextSchema, idSchema, metricBatchSchema, metricValuesSchema, parseBoundary,
    type CallContext, type CallOptions, type Outcome, type UnitOfWork } from '@open-marketing/contracts';
import { jobTenant } from '@open-marketing/jobs';
import { campaignResultsQuerySchema, type MetricDay, type MetricsRepoPort } from '@open-marketing/measure';
import { capabilityToolName } from './agent-plugin-backends.js';
import { localFailure } from './local-auth.js';

export const adResultsQuerySchema = campaignResultsQuerySchema.extend({ vendorAdId: idSchema.describe("Exact ad identifier assigned by the ad platform.") });
type AdResultsQuery = z.infer<typeof adResultsQuerySchema>;
const planSchema = z.strictObject({ campaignId: idSchema, deploymentOperationId: idSchema });
const rowSchema = z.strictObject({ day: z.iso.date(), metrics: metricValuesSchema,
    currency: metricBatchSchema.shape.currency, timezone: metricBatchSchema.shape.timezone,
    complete: z.boolean(), freshness: metricBatchSchema.shape.freshness, finality: metricBatchSchema.shape.finality });
export const adResultsSchema = z.strictObject({
    query: adResultsQuerySchema, plan: planSchema.nullable(), rows: rowSchema.array().max(31),
});
type AdResults = z.infer<typeof adResultsSchema>;
type Lookup = Pick<AdResultsQuery, 'pluginId' | 'accountId' | 'vendorAdId'> & { context: CallContext; vendorCampaignId: string };

/** Join normalized ad-day rows to immutable creation evidence at read time. Old observations
 * inherit the same link on read. Missing linkage is explicit and no result includes a vendor body. */
export async function adResults(required: { context: CallContext; query: AdResultsQuery; repo: Pick<MetricsRepoPort, 'readDays'>;
    lookup(input: Lookup, options?: CallOptions): Promise<Outcome<AdResults['plan']>> }, options?: CallOptions): Promise<Outcome<AdResults>> {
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

/** Reuse the existing scoped job journal. The exact destination and the receipt must agree
 * on the account, the campaign, and the ad ID. Return only validated plan identifiers. */
export async function readAdPlan(required: Lookup & { unit: UnitOfWork }, options?: CallOptions): Promise<Outcome<AdResults['plan']>> {
    if (options?.signal?.aborted) return localFailure({ code: 'cancelled', message: 'Ad reporting cancelled' });
    try {
        const { rows } = await required.unit.transaction({ work: ({ session }) => session.query({
            text: `SELECT DISTINCT
                json_extract(j.payload, '$.payload.input.arguments.request.arguments.input.campaignId') AS campaignId,
                json_extract(j.payload, '$.operationId') AS deploymentOperationId
              FROM job j JOIN job_attempt e ON e.job_id=j.id AND e.tenant_id=j.tenant_id
              JOIN json_each(j.payload, '$.payload.input.arguments.request.pausedCampaignCalls') c
              JOIN json_each(e.evidence_id, '$.result.references') ref
              WHERE j.tenant_id=$1 AND j.operation='agent-plugin.invoke'
                AND json_extract(j.payload, '$.payload.input.arguments.intent')='deploy-paused'
                AND e.event_type IN ('campaign_result','campaign_ack','campaign_outcome')
                AND json_extract(c.value, '$.envelope.operationId')=json_extract(e.evidence_id, '$.operationId')
                AND json_extract(c.value, '$.envelope.accountId')=$2
                AND json_extract(c.value, '$.arguments.tool')=$3
                AND json_extract(e.evidence_id, '$.result.references.campaign')=$4
                AND (ref.key='ad' OR ref.key GLOB 'ad:[0-9]*') AND ref.value=$5
                AND EXISTS (SELECT 1 FROM json_each(e.evidence_id, '$.result.entityIds') ids WHERE ids.value=$5)
              LIMIT 2`,
            values: [jobTenant(required), required.accountId,
                capabilityToolName({ pluginId: required.pluginId, capabilityId: 'campaign_deploy_paused' }),
                required.vendorCampaignId, required.vendorAdId],
        }) });
        if (rows.length > 1) return localFailure({ code: 'conflict', message: 'More than one saved plan claims this ad' });
        return parseBoundary({ schema: planSchema.nullable(), input: rows[0] ?? null });
    } catch { return localFailure({ code: 'unavailable', message: 'Ad deployment linkage unavailable' }); }
}
