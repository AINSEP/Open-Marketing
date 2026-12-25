import { z } from 'zod';
import { epochSchema, type CallContext, type UnitOfWork } from '@open-marketing/contracts';
import { jobTenant } from '@open-marketing/jobs';

const historyRowSchema = z.object({ plugin_id: z.string(), connection_id: z.string(), account_id: z.string(),
    last_success: epochSchema.nullable(), failing_since: epochSchema.nullable(), last_failure: epochSchema.nullable(),
    last_code: z.string().nullable() });
export type HistoryRow = z.infer<typeof historyRowSchema>;

/** A failure is any settled fetch that did not succeed; a local deferral is not one. */
const historySql = `WITH sync AS (
    SELECT json_extract(j.payload,'$.payload.pluginId') AS plugin_id, json_extract(j.payload,'$.payload.connectionId') AS connection_id,
        json_extract(j.payload,'$.payload.accountId') AS account_id, a.event_type AS event, a.state AS state, a.observed_at AS at, a.evidence_id AS evidence
    FROM job j JOIN job_attempt a ON a.job_id=j.id AND a.tenant_id=j.tenant_id
    WHERE j.tenant_id=$1 AND j.operation='measure.sync_metrics'
        AND (a.event_type=$2 OR (a.event_type='complete' AND a.state IN ('succeeded','failed','retry','reconcile')))
        AND ($3 IS NULL OR json_extract(j.payload,'$.payload.connectionId')=$3)
), ok AS (SELECT plugin_id, connection_id, account_id, MAX(at) AS at FROM sync
    WHERE event='complete' AND state='succeeded' GROUP BY plugin_id, connection_id, account_id)
SELECT s.plugin_id, s.connection_id, s.account_id, ok.at AS last_success,
    MIN(CASE WHEN s.state<>'succeeded' AND s.at > COALESCE(ok.at,-1) THEN s.at END) AS failing_since,
    MAX(CASE WHEN s.state<>'succeeded' THEN s.at END) AS last_failure,
    MAX(CASE WHEN s.event=$2 AND s.at > COALESCE(ok.at,-1) THEN printf('%016d', s.at) || json_extract(s.evidence,'$.code') END) AS last_code
FROM sync s LEFT JOIN ok ON ok.plugin_id=s.plugin_id AND ok.connection_id=s.connection_id AND ok.account_id=s.account_id
GROUP BY s.plugin_id, s.connection_id, s.account_id`;

export async function readReportingHistory(required: { unit: UnitOfWork; context: CallContext; event: string; connectionId: string | null }): Promise<HistoryRow[]> {
    const rows = await required.unit.transaction({ work: async ({ session }) => (await session.query({ text: historySql,
        values: [jobTenant({ context: required.context }), required.event, required.connectionId] })).rows });
    return z.array(historyRowSchema).parse(rows);
}

export async function readReportingCooldown(required: { unit: UnitOfWork; tenantId: string; event: string; pluginId: string; accountId: string }): Promise<number> {
    return required.unit.transaction({ work: async ({ session }) => {
        const { rows } = await session.query({ text: `SELECT MAX(json_extract(a.evidence_id,'$.until')) AS until_ms
            FROM job j JOIN job_attempt a ON a.job_id=j.id AND a.tenant_id=j.tenant_id
            WHERE j.tenant_id=$1 AND j.operation='measure.sync_metrics' AND a.event_type=$2
            AND json_extract(j.payload,'$.payload.pluginId')=$3 AND json_extract(j.payload,'$.payload.accountId')=$4`,
            values: [required.tenantId, required.event, required.pluginId, required.accountId] });
        return epochSchema.nullable().parse(rows[0]?.until_ms) ?? 0;
    } });
}
