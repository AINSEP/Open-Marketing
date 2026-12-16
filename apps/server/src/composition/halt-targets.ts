import { campaignStatusOutputSchema, haltStopRequestSchema } from '@open-marketing/contracts';
import type { CallContext, HaltStopRequest, IdPort, Outcome } from '@open-marketing/contracts';
import type { HaltReceipt } from '@open-marketing/safety';
import { digestArguments } from '@open-marketing/safety';
import { localFailure } from './local-auth.js';

/** One vendor stop payload: the plugin that owns it and the exact request safety will authorize. */
export type HaltTarget = { readonly pluginId: string; readonly request: HaltStopRequest };
type Connection = { readonly connectionId: string; readonly pluginId: string };
type Definition = { readonly sourcePackage?: { readonly id: string }; readonly revision: string };

/** Ports are host-owned: deployment evidence stays in jobs, plugin identity in integrations,
 * executable revisions in catalog discovery and campaign ownership in the plugin read. */
export type HaltTargetPorts = {
    listConnections(input: { context: CallContext }): Promise<Outcome<readonly Connection[]>>;
    definitions(input: { context: CallContext }): Promise<Outcome<readonly Definition[]>>;
    deployedCampaigns(input: { context: CallContext; accountId: string }): Promise<Outcome<readonly { readonly connectionId: string; readonly campaignId: string }[]>>;
    readCampaigns(input: { context: CallContext; pluginId: string; connection: { connectionId: string; accountId: string }; campaignIds: readonly string[] }): Promise<Outcome<unknown>>;
    ids: IdPort;
};

/** Group acknowledged deployments by owning plugin and connection; never guess a vendor stop. */
function groupTargets(required: { deployed: readonly { connectionId: string; campaignId: string }[]; connections: readonly Connection[] }): Outcome<Map<string, { connectionId: string; campaignIds: string[] }>> {
    const pluginByConnection = new Map(required.connections.map(row => [row.connectionId, row.pluginId]));
    const groups = new Map<string, { connectionId: string; campaignIds: string[] }>();
    for (const deployed of required.deployed) {
        const pluginId = pluginByConnection.get(deployed.connectionId);
        if (!pluginId) return localFailure({ code: 'forbidden', message: 'Stop connection is not in this workspace' });
        const group = groups.get(pluginId) ?? { connectionId: deployed.connectionId, campaignIds: [] };
        if (group.connectionId !== deployed.connectionId) return localFailure({ code: 'conflict', message: 'One ad account maps to multiple stop connections' });
        if (!group.campaignIds.includes(deployed.campaignId)) group.campaignIds.push(deployed.campaignId);
        groups.set(pluginId, group);
    }
    return { ok: true, value: groups };
}

/** Build one typed stop request per vendor from deployed campaign evidence.
 * The local halt receipt binds every request; the plugin digest is the current executable revision.
 * @example await buildHaltTargets({ ...ports, context, receipt });
 * @complexity O(d log d + p), d <= 100 deployments and p <= 10 installed plugins; no vendor call.
 */
export async function buildHaltTargets(required: HaltTargetPorts & { context: CallContext; receipt: HaltReceipt }): Promise<Outcome<readonly HaltTarget[]>> {
    const connections = await required.listConnections({ context: required.context });
    if (!connections.ok) return connections;
    const deployed = await required.deployedCampaigns({ context: required.context, accountId: required.receipt.adAccountId });
    if (!deployed.ok) return deployed;
    if (deployed.value.length === 0) return { ok: true, value: [] };
    const definitions = await required.definitions({ context: required.context });
    if (!definitions.ok) return definitions;
    const grouped = groupTargets({ deployed: deployed.value, connections: connections.value });
    if (!grouped.ok) return grouped;
    return targetRequests({ ...required, definitions: definitions.value, groups: grouped.value });
}

async function targetRequests(required: { context: CallContext; receipt: HaltReceipt; ids: IdPort;
    definitions: readonly Definition[]; groups: ReadonlyMap<string, { connectionId: string; campaignIds: string[] }> }): Promise<Outcome<readonly HaltTarget[]>> {
    const targets: HaltTarget[] = [];
    for (const [pluginId, group] of required.groups) {
        if (group.campaignIds.length > 100) return localFailure({ code: 'limit_exceeded', message: 'Too many campaigns for one stop request' });
        const revision = required.definitions.find(definition => definition.sourcePackage?.id === pluginId)?.revision;
        if (!revision) return localFailure({ code: 'unavailable', message: 'Stop plugin revision unavailable' });
        const request = await stopRequest({ ...required, pluginId, connectionId: group.connectionId, campaignIds: group.campaignIds, revision });
        if (!request.ok) return request;
        targets.push({ pluginId, request: request.value });
    }
    return { ok: true, value: targets };
}

async function stopRequest(required: { context: CallContext; receipt: HaltReceipt; ids: IdPort; pluginId: string; connectionId: string; campaignIds: readonly string[]; revision: string }): Promise<Outcome<HaltStopRequest>> {
    const argumentsValue = { adAccountId: required.receipt.adAccountId, entityIds: [...required.campaignIds], action: 'pause' as const };
    const digest = digestArguments({ arguments: argumentsValue });
    if (!digest.ok) return digest;
    const parsed = haltStopRequestSchema.safeParse({ ...argumentsValue, operationId: required.ids.next({}), scope: required.context.scope,
        connectionId: required.connectionId, haltId: required.receipt.haltId, haltEpoch: required.receipt.epoch, pluginDigest: required.revision,
        bindingId: required.pluginId + '.stop.v1', argumentsDigest: digest.value });
    return parsed.success ? { ok: true, value: parsed.data } : localFailure({ code: 'invalid_input', message: 'Invalid stop request' });
}

/** Recheck that every entity still belongs to the bound vendor account before a stop permit.
 * The plugin owns ownership and the host validates its typed output; no mutation here.
 * @example await verifyHaltTarget({ ...ports, context, request });
 * @complexity One connection scan and one bounded plugin read for <=100 campaign IDs.
 */
export async function verifyHaltTarget(required: HaltTargetPorts & { context: CallContext; request: HaltStopRequest }): Promise<Outcome<void>> {
    const connections = await required.listConnections({ context: required.context });
    if (!connections.ok) return connections;
    const pluginId = connections.value.find(row => row.connectionId === required.request.connectionId)?.pluginId;
    if (!pluginId) return localFailure({ code: 'forbidden', message: 'Stop connection is not in this workspace' });
    const read = await required.readCampaigns({ context: required.context, pluginId,
        connection: { connectionId: required.request.connectionId, accountId: required.request.adAccountId }, campaignIds: required.request.entityIds });
    if (!read.ok) return read;
    const parsed = campaignStatusOutputSchema.safeParse(read.value);
    if (!parsed.success || !parsed.data.complete || parsed.data.campaigns.length !== required.request.entityIds.length
        || parsed.data.campaigns.some(row => row.status === 'unknown')) {
        return localFailure({ code: 'unavailable', message: 'Remote stop targets are not verified campaigns' });
    }
    return { ok: true, value: undefined };
}
