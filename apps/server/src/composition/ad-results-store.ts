import { z } from 'zod';
import { idSchema, parseBoundary, type CallContext, type CallOptions, type Outcome, type UnitOfWork } from '@open-marketing/contracts';
import { jobTenant } from '@open-marketing/jobs';
import { capabilityToolName } from './agent-plugin-backends.js';
import { localFailure } from './local-auth.js';

export const adPlanSchema = z.strictObject({ campaignId: idSchema, deploymentOperationId: idSchema }).nullable();
export type AdPlanLookup = { context: CallContext; pluginId: string; accountId: string; vendorAdId: string; vendorCampaignId: string };

/** Reuse the existing scoped job journal. The exact destination and the receipt must agree
 * on the account, the campaign, and the ad ID. Return only validated plan identifiers. */
export async function readAdPlan(required: AdPlanLookup & { unit: UnitOfWork }, options?: CallOptions): Promise<Outcome<z.infer<typeof adPlanSchema>>> {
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
        return parseBoundary({ schema: adPlanSchema, input: rows[0] ?? null });
    } catch { return localFailure({ code: 'unavailable', message: 'Ad deployment linkage unavailable' }); }
}
