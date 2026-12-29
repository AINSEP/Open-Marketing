import { z } from 'zod';
import { idSchema, type CallContext, type Outcome, type SqlSession, type UnitOfWork } from '@open-marketing/contracts';
import { jobTenant } from '@open-marketing/jobs';
import type { ApprovalAnswer } from '@open-marketing/safety';

export const deploymentName = 'om_campaign_deploy_paused';

export async function readCampaignCreationJobId(input: { context: CallContext; operationId: string; database: UnitOfWork }): Promise<string | undefined> {
    const rows = await input.database.transaction({ work: ({ session }) => session.query({
        text: 'SELECT id FROM job WHERE tenant_id=$1 AND idempotency_key=$2 AND operation=$3',
        values: [jobTenant(input), 'campaign:' + input.operationId, 'campaign.create'],
    }) });
    return z.array(z.object({ id: idSchema })).max(1).parse(rows.rows)[0]?.id;
}

export async function hasPendingCampaignDeployment({ unit, context, campaignId }: { unit: UnitOfWork; context: CallContext; campaignId: string }): Promise<boolean> {
    const pending = await unit.transaction({ work: ({ session }) => session.query({ text: `SELECT 1 FROM server_tool_operations
            WHERE owner_id=$1 AND workspace_id=$2 AND status IN ('pending','dispatching')
            AND json_extract(payload,'$.call.name')='om_campaign_deploy_paused'
            AND json_extract(payload,'$.call.input.campaignId')=$3 LIMIT 1`,
        values: [context.scope.ownerId, context.scope.workspaceId, campaignId] }) });
    return pending.rows.length > 0;
}

/** Save the explicit owner's Cancel on the scoped campaign in the same transaction as
 * the answer audit. Exact cancellation happens before vendor preparation or dispatch. */
export async function recordCampaignDeploymentCancel({ session, context, answer }: { session: SqlSession; context: CallContext; answer: ApprovalAnswer }): Promise<Outcome<void>> {
    const { choice, cardId, operationId, argumentsDigest } = answer.response;
    if (choice === 'cancel') await session.query({ text: `UPDATE campaign SET record_json=json_set(record_json,'$.cancelledDeployment',$3)
        WHERE owner_id=$1 AND workspace_id=$2 AND campaign_id LIKE 'neutral-campaign-%' AND campaign_id=(
          SELECT json_extract(payload,'$.call.input.campaignId') FROM server_tool_operations
          WHERE owner_id=$1 AND workspace_id=$2 AND operation_id=$3 AND card_id=$4 AND status='pending'
            AND json_extract(payload,'$.call.name')=$5 AND json_extract(payload,'$.card.argumentsDigest')=$6
            AND COALESCE(json_extract(payload,'$.request.arguments.revision'),0)=COALESCE(json_extract(campaign.record_json,'$.revision'),0)
        )`, values: [context.scope.ownerId, context.scope.workspaceId, operationId, cardId, deploymentName, argumentsDigest] });
    return { ok: true, value: undefined };
}
