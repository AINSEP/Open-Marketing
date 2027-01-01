import type { SqlSession } from '@open-marketing/contracts';
import type { PluginJobReads } from '../composition/plugin-job-read-port.js';

export function createPluginJobReads({ session }: { session: SqlSession }): PluginJobReads {
    return {
        findAdPlans(required) {
            return session.query({ text: adPlans, values: [required.tenantId, required.accountId, required.tool, required.campaign, required.ad] });
        },
        findInvocation(required) {
            return session.query({ text: "SELECT id,payload,state FROM job WHERE tenant_id=$1 AND idempotency_key=$2 AND operation='agent-plugin.invoke'", values: [required.tenantId, required.operationKey] });
        },
        findDeployments(required) {
            return session.query({ text: `WITH page AS (
            SELECT json_extract(value, '$.campaignId') AS campaign_id, json_extract(value, '$.draftOperationId') AS draft_operation_id FROM json_each($1)
        ), ranked AS (
            SELECT j.id, j.payload, j.state, j.idempotency_key, p.campaign_id,
                row_number() OVER (PARTITION BY p.campaign_id ORDER BY j.created_at DESC, j.id DESC) AS rank
            FROM job j JOIN page p
                ON json_extract(j.payload, '$.payload.input.arguments.request.arguments.input.campaignId') = p.campaign_id
                AND json_extract(j.payload, '$.payload.input.arguments.request.arguments.campaign.operationId') = p.draft_operation_id
            WHERE j.tenant_id=$2 AND j.operation='agent-plugin.invoke'
                AND json_extract(j.payload, '$.payload.pluginId')='om-campaigns'
                AND json_extract(j.payload, '$.payload.input.arguments.intent')='deploy-paused'
        ) SELECT id, payload, state, idempotency_key, campaign_id FROM ranked WHERE rank=1 LIMIT 100`, values: [JSON.stringify(required.drafts), required.tenantId] });
        },
        findStopTargets(required) {
            return session.query({ text: `SELECT id, payload FROM job
            WHERE tenant_id=$1 AND operation='agent-plugin.invoke'
                AND json_extract(payload, '$.payload.pluginId')='om-campaigns'
                AND json_extract(payload, '$.payload.input.arguments.intent')='deploy-paused'
                AND ($2 IS NULL OR json_extract(payload, '$.payload.input.arguments.request.arguments.input.campaignId')=$2)
            ORDER BY created_at DESC, id DESC LIMIT 100`, values: [required.tenantId, required.campaignId] });
        },
        readEvidence(required) {
            return session.query({ text: "SELECT evidence_id FROM job_attempt WHERE job_id=$1 AND tenant_id=$2 AND event_type NOT IN ('inline_claim','inline_release') AND evidence_id IS NOT NULL ORDER BY sequence LIMIT $3", values: [required.jobId, required.tenantId, required.limit] });
        },
        findActiveJobs(required) {
            return session.query({ text: "SELECT operation,CASE WHEN length(CAST(payload AS BLOB)) <= 65536 THEN payload ELSE NULL END AS payload FROM job WHERE tenant_id=$1 AND state IN ('pending','leased','dispatching','retry','reconcile') ORDER BY id LIMIT 1001", values: [required.tenantId] });
        },
    };
}

/** Unversioned checkpoints use the original layout. Result and acknowledgement entries hold
 * a receipt directly, while a completed outcome wraps it. Keep both readers together. */
const adPlans = `WITH journal AS (
    SELECT json_extract(j.payload, '$.payload.input.arguments.request.arguments.input.campaignId') AS campaignId,
           json_extract(j.payload, '$.operationId') AS deploymentOperationId,
           coalesce(json_extract(e.evidence_id, '$.version'), 1) AS version,
           CASE WHEN e.event_type='campaign_outcome' AND json_type(e.evidence_id, '$.result.ok')='true'
                THEN json_extract(e.evidence_id, '$.result.value')
                ELSE json_extract(e.evidence_id, '$.result') END AS receipt
    FROM job j JOIN job_attempt e ON e.job_id=j.id AND e.tenant_id=j.tenant_id
    JOIN json_each(j.payload, '$.payload.input.arguments.request.pausedCampaignCalls') c
    WHERE j.tenant_id=$1 AND j.operation='agent-plugin.invoke'
      AND json_extract(j.payload, '$.payload.input.arguments.intent')='deploy-paused'
      AND e.event_type IN ('campaign_result','campaign_ack','campaign_outcome')
      AND json_extract(c.value, '$.envelope.operationId')=json_extract(e.evidence_id, '$.operationId')
      AND json_extract(c.value, '$.envelope.accountId')=$2
      AND json_extract(c.value, '$.arguments.tool')=$3
)
SELECT DISTINCT campaignId, deploymentOperationId, version FROM journal
WHERE version <> 1 OR (
    json_extract(receipt, '$.references.campaign')=$4
    AND EXISTS (SELECT 1 FROM json_each(receipt, '$.references') ref
        WHERE (ref.key='ad' OR ref.key GLOB 'ad:[0-9]*') AND ref.value=$5)
    AND EXISTS (SELECT 1 FROM json_each(receipt, '$.entityIds') ids WHERE ids.value=$5)
)
ORDER BY version = 1 LIMIT 2`;
