import { capabilityCatalog, idSchema } from '@open-marketing/contracts';
import type { CallContext, CallOptions, Outcome } from '@open-marketing/contracts';
import { localFailure } from './local-auth.js';

type Target = { readonly connectionId: string; readonly accountId: string; readonly campaignId: string };
type Connection = { readonly connectionId: string; readonly pluginId: string };

/** What a hand pause reports: paused only when every remote campaign's readback shows it paused. */
export type CampaignPauseReceipt = { readonly campaignId: string; readonly status: 'paused' | 'unknown'; readonly remoteCampaigns: number };

/** Host-owned ports: deployment evidence stays in jobs, plugin identity in integrations and the
 * vendor call behind the plugin backend's typed campaign.cut.v1 path. */
export type CampaignPausePorts = {
    listConnections(input: { context: CallContext }): Promise<Outcome<readonly Connection[]>>;
    deployedCampaign(input: { context: CallContext; campaignId: string }, optional?: CallOptions): Promise<Outcome<readonly Target[]>>;
    pause(input: { context: CallContext; pluginId: string; connection: { connectionId: string; accountId: string }; entityId: string; operationId: string },
        optional?: CallOptions): Promise<Outcome<unknown>>;
};

const cutOutput = capabilityCatalog['campaign.cut.v1'].output;

/** Pause every remote campaign a sent campaign's saved deployment names. This only reduces spend
 * and never turns anything on; each remote call gets its own operation ID derived from the reviewed one.
 * @example await pauseSentCampaign({ ...ports, context, campaignId, operationId });
 * @complexity O(t) sequential plugin calls, t <= 4 deployment destinations.
 */
export async function pauseSentCampaign(required: CampaignPausePorts & { context: CallContext; campaignId: string; operationId: string },
    optional?: CallOptions): Promise<Outcome<CampaignPauseReceipt>> {
    if (!idSchema.safeParse(required.campaignId).success || !idSchema.safeParse(required.operationId).success)
        return localFailure({ code: 'invalid_input', message: 'Invalid campaign pause' });
    const targets = await required.deployedCampaign({ context: required.context, campaignId: required.campaignId }, optional);
    if (!targets.ok) return targets;
    if (targets.value.length === 0) return localFailure({ code: 'conflict', message: 'This campaign was not sent to an ad platform, so there is nothing to pause there' });
    const connections = await required.listConnections({ context: required.context });
    if (!connections.ok) return connections;
    let paused = 0;
    for (const [index, target] of targets.value.entries()) {
        const result = await pauseTarget({ ...required, connections: connections.value, target, operationId: required.operationId + ':' + index }, optional);
        if (!result.ok) return result;
        if (result.value) paused += 1;
    }
    return { ok: true, value: { campaignId: required.campaignId, status: paused === targets.value.length ? 'paused' : 'unknown', remoteCampaigns: targets.value.length } };
}

/** True only when the plugin readback shows the remote campaign configured as paused. */
async function pauseTarget(required: CampaignPausePorts & { context: CallContext; connections: readonly Connection[]; target: Target; operationId: string },
    optional?: CallOptions): Promise<Outcome<boolean>> {
    const { target } = required;
    const pluginId = required.connections.find(row => row.connectionId === target.connectionId)?.pluginId;
    if (!pluginId) return localFailure({ code: 'forbidden', message: 'The ad platform connection is no longer in this workspace' });
    const result = await required.pause({ context: required.context, pluginId, connection: { connectionId: target.connectionId, accountId: target.accountId },
        entityId: target.campaignId, operationId: required.operationId }, optional);
    if (!result.ok) return result;
    const observed = cutOutput.safeParse(result.value);
    return { ok: true, value: observed.success && observed.data.status === 'observed' && observed.data.configured === 'paused' };
}
