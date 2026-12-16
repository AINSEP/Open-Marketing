import { idSchema, pageQuerySchema, timeWindowSchema, digestSchema, moneySchema, parseBoundary } from '@open-marketing/contracts';
import { resourceId } from '../om-tool-schema.js';
import { z } from 'zod';
import { readAddonCatalog, type AddonToolDependencies } from '../addon-tools.js';
import { readCampaign, readCampaigns, type OwnerServices } from '../inbound/owner.js';
import { routes } from '../cli/http.js';
import { localFailure } from '../composition/local-auth.js';
import { campaignEditReceiptSchema, campaignPauseReceiptSchema, campaignRefSchema, duplicateCampaignSchema, pauseCampaignSchema, saveCampaignLocallySchema, updateCampaignSchema, type CampaignService } from '@open-marketing/campaigns';
import type { OmToolDefinition } from '../om-tool-types.js';
import { serviceDefinition, scopedReadContext, workspaceItemReview } from './service-definition.js';

export function campaignReadDefinitions({ services }: { services: OwnerServices }) {
    const id = z.strictObject({ id: resourceId });
    return [
        serviceDefinition({ name: 'om_campaigns_list', capability: 'Campaign list with saved deployment operation IDs and statuses', schema: pageQuerySchema, policy: 'read', ownerRoute: 'campaigns', outputSchema: routes.campaigns.schema,
            invoke: ({ context, value: query, signal }) => readCampaigns({ context, services, query }, { signal }) }),
        serviceDefinition({ name: 'om_campaigns_get', capability: 'Campaign details including revision, saved settings and deployment status', schema: id, policy: 'read', ownerRoute: 'campaign', outputSchema: routes.campaign.schema,
            invoke: async ({ context, value, signal }) => {
                const found = await readCampaign({ context, services, campaignId: value.id }, { signal });
                if (!found.ok) return found;
                return found.value ? { ok: true, value: found.value } : localFailure({ code: 'forbidden', message: 'Campaign unavailable in scope' });
            } }),
    ];
}

/** Paused creation and launch proposal use owning campaign workflows. Launch requires the
 * verified safety/outbox binding (I-2), so no second generic card wraps its existing approval.
 */
export function campaignDefinitions(required: { campaignWorkflow?: CampaignService; addons?: AddonToolDependencies }): OmToolDefinition[] {
    const service = required.campaignWorkflow;
    if (!service) return [];
    const addons = required.addons?.addons;
    const save = serviceDefinition({ name: 'om_campaign_save_local',
        capability: 'Save a campaign only here, without sending or spending. For “save it paused” use {state:"paused",campaign:{...},dailySpendCap?}. Images and links can be left out until sending. If images are supplied, use owned Media IDs and their digest. Targets may be empty for local Paused. For changes to a saved campaign, read its revision and use om_campaign_update. A bare campaign input saves a Draft',
        policy: 'write', sideEffects: 'local-record', schema: saveCampaignLocallySchema,
        invoke: ({ context, value, signal }) => service.saveLocal({ context, ...('state' in value
            ? { campaign: value.campaign, localState: value.state, dailySpendCap: value.dailySpendCap }
            : { campaign: value }) }, { signal }) });
    return [
        { ...save, async preflight({ context, input, signal }) {
            if (!addons) return { ok: true, value: undefined };
            const campaign = parseBoundary({ schema: saveCampaignLocallySchema, input });
            if (!campaign.ok) return campaign;
            if ('state' in campaign.value) return { ok: true, value: undefined };
            const catalog = await readAddonCatalog({ context: scopedReadContext({ context }), addons, kind: 'agent-plugin' }, { signal });
            if (!catalog.ok) return catalog;
            const pluginIds = new Set(catalog.value.filter(addon => addon.kind === 'agent-plugin').map(addon => addon.id));
            if (campaign.value.targets.some(target => !pluginIds.has(target.pluginId))) return localFailure({ code: 'invalid_input',
                message: 'Unknown targets.pluginId. Choose an installed agent plugin ID from addons_list. Put the saved connection ID from integrations_list in targets.connectionId.' });
            return { ok: true, value: undefined };
        } },
        serviceDefinition({ name: 'om_campaign_get_local', capability: 'Read the campaign ID, revision (missing means 0), local state and saved settings before an update or a duplicate', policy: 'read', schema: z.strictObject({ campaignId: idSchema }),
            invoke: ({ context, value, signal }) => service.getLocal({ context, ...value }, { signal }) }),
        ...campaignEditDefinitions({ service }),
        serviceDefinition({ name: 'om_campaign_create_paused', bindOperationId: true, capability: 'Legacy synthetic sandbox fixture only. For actual campaigns and images, use om_campaign_save_local with state:"paused"', policy: 'write', sideEffects: 'local-record', schema: z.strictObject({ operationId: idSchema, connectionId: idSchema, accountId: idSchema, name: z.string().min(1).max(200), objective: idSchema, creativeIds: idSchema.array().min(1).max(100), creativeDigest: digestSchema, placements: idSchema.array().min(1).max(100) }),
            async invoke({ context, value: draft, signal }) {
                const created = await service.createPaused({ context, draft }, { signal });
                return created.ok ? { ok: true, value: { ...created.value, operationId: draft.operationId } } : created;
            } }),
        serviceDefinition({ name: 'om_campaign_propose_launch', capability: 'Launch proposal', policy: 'write', schema: z.strictObject({ campaignId: idSchema, flight: z.strictObject({ window: timeWindowSchema, expectedExposure: moneySchema, timezone: idSchema }) }),
            invoke: ({ context, value, signal }) => service.proposeLaunch({ context, ...value }, { signal }) }),
        serviceDefinition({ name: 'om_campaign_reconcile', capability: 'Campaign reconcile', policy: 'read', schema: z.strictObject({ operationId: idSchema }),
            invoke: ({ context, value, signal }) => service.reconcile({ context, ...value }, { signal }) }),
    ];
}

function campaignEditDefinitions({ service }: { service: CampaignService }): OmToolDefinition[] {
    const outputSchema = campaignEditReceiptSchema;
    const sideEffects = 'local-record' as const;
    const pause = serviceDefinition({ name: 'om_campaign_pause', bindOperationId: true,
        capability: 'Pause a campaign that was already sent to the ad platform. This only reduces spending; it never turns ads on or starts a new budget. Read the campaign first for campaignId and its saved deployment operation ID',
        schema: pauseCampaignSchema, policy: 'write', sideEffects: 'external-stop', outputSchema: campaignPauseReceiptSchema,
        async prepareReview({ context, value, signal }) {
            const found = await service.getLocal({ context, campaignId: value.campaignId }, { signal });
            if (!found.ok) return found;
            if (!found.value) return localFailure({ code: 'forbidden', message: 'Campaign unavailable in scope' });
            return { ok: true, value: { reviewTitle: 'Pause this campaign at the ad platform?', reviewFacts: [
                { label: 'Campaign', value: found.value.campaign.name }, { label: 'Account', value: 'Connected ad account' }] } };
        },
        invoke: ({ context, value, operationId, signal }) => service.pause({ context, ...value, operationId: operationId ?? '' }, { signal }) });
    return [
        { ...pause, exactApproval: true },
        serviceDefinition({ name: 'om_campaign_update', capability: 'Change a saved Draft or Paused campaign that was not sent. Read the campaign first for campaignId and revision. Nothing is sent or spent',
            schema: updateCampaignSchema, policy: 'write', sideEffects, outputSchema,
            invoke: ({ context, value, signal }) => service.updateLocal({ context, ...value }, { signal }) }),
        serviceDefinition({ name: 'om_campaign_duplicate', capability: 'Make a new local copy of the saved campaign with its current settings. Nothing is sent or started',
            schema: duplicateCampaignSchema, policy: 'write', sideEffects, outputSchema,
            invoke: ({ context, value, operationId, signal }) => service.duplicateLocal({ context, ...value, operationId: operationId ?? '' }, { signal }) }),
        serviceDefinition({ name: 'om_campaign_delete', capability: 'Permanently delete a saved campaign that was not sent. This cannot be undone',
            schema: campaignRefSchema, policy: 'destructive', ownerOnly: true, sideEffects, outputSchema,
            async prepareReview({ context, value, signal }) {
                const checked = await service.checkLocalEdit({ context, ...value }, { signal });
                return checked.ok ? workspaceItemReview({ title: 'Delete this campaign permanently?', name: checked.value.campaign.name, kind: 'Campaign' }) : checked;
            },
            invoke: ({ context, value, signal }) => service.deleteLocal({ context, ...value }, { signal }) }),
    ];
}
