import { idSchema, pageQuerySchema, timeWindowSchema, digestSchema, moneySchema, parseBoundary, neutralCampaignLaunchSchema } from '@open-marketing/contracts';
import { resourceId } from '../om-tool-schema.js';
import { z } from 'zod';
import { readAddonCatalog, type AddonToolDependencies } from '../addon-tools.js';
import { readCampaign, readCampaigns, type OwnerServices } from '../inbound/owner.js';
import { routes } from '../cli/http.js';
import { localFailure } from '../composition/local-auth.js';
import type { CampaignService } from '@open-marketing/campaigns';
import type { OmToolDefinition } from '../om-tool-types.js';
import { serviceDefinition, scopedReadContext } from './service-definition.js';

export function campaignReadDefinitions({ services }: { services: OwnerServices }) {
    const id = z.strictObject({ id: resourceId });
    return [
        serviceDefinition({ name: 'om_campaigns_list', capability: 'Campaign list with saved deployment operation IDs and statuses', schema: pageQuerySchema, policy: 'read', ownerRoute: 'campaigns', outputSchema: routes.campaigns.schema,
            invoke: ({ context, value: query, signal }) => readCampaigns({ context, services, query }, { signal }) }),
        serviceDefinition({ name: 'om_campaigns_get', capability: 'Campaign summary with saved deployment operation ID and status. For original ad settings use om_campaign_get_local', schema: id, policy: 'read', ownerRoute: 'campaign', outputSchema: routes.campaign.schema,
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
        capability: 'Neutral campaign local draft. Use addons_list for targets.pluginId and integrations_list for targets.connectionId',
        policy: 'write', schema: neutralCampaignLaunchSchema,
        invoke: ({ context, value: campaign, signal }) => service.saveLocal({ context, campaign }, { signal }) });
    return [
        { ...save, async preflight({ context, input, signal }) {
            if (!addons) return { ok: true, value: undefined };
            const campaign = parseBoundary({ schema: neutralCampaignLaunchSchema, input });
            if (!campaign.ok) return campaign;
            const catalog = await readAddonCatalog({ context: scopedReadContext({ context }), addons, kind: 'agent-plugin' }, { signal });
            if (!catalog.ok) return catalog;
            const pluginIds = new Set(catalog.value.filter(addon => addon.kind === 'agent-plugin').map(addon => addon.id));
            if (campaign.value.targets.some(target => !pluginIds.has(target.pluginId))) return localFailure({ code: 'invalid_input',
                message: 'Unknown targets.pluginId. Choose an installed agent plugin ID from addons_list. Put the saved connection ID from integrations_list in targets.connectionId.' });
            return { ok: true, value: undefined };
        } },
        serviceDefinition({ name: 'om_campaign_get_local', capability: 'Read the full saved campaign draft to reuse or copy a prior ad, including destination URL, creative, targeting countries, daily budget and account settings', policy: 'read', schema: z.strictObject({ campaignId: idSchema }),
            invoke: ({ context, value, signal }) => service.getLocal({ context, ...value }, { signal }) }),
        serviceDefinition({ name: 'om_campaign_create_paused', capability: 'Paused/draft campaign creation (local sandbox-account / sandbox-campaigns / sandbox-creative)', policy: 'write', sideEffects: 'local-record', schema: z.strictObject({ operationId: idSchema, connectionId: idSchema, accountId: idSchema, name: z.string().min(1).max(200), objective: idSchema, creativeIds: idSchema.array().min(1).max(100), creativeDigest: digestSchema, placements: idSchema.array().min(1).max(100) }),
            invoke: ({ context, value: draft, signal }) => service.createPaused({ context, draft }, { signal }) }),
        serviceDefinition({ name: 'om_campaign_propose_launch', capability: 'Launch proposal', policy: 'write', schema: z.strictObject({ campaignId: idSchema, flight: z.strictObject({ window: timeWindowSchema, expectedExposure: moneySchema, timezone: idSchema }) }),
            invoke: ({ context, value, signal }) => service.proposeLaunch({ context, ...value }, { signal }) }),
        serviceDefinition({ name: 'om_campaign_reconcile', capability: 'Campaign reconcile', policy: 'read', schema: z.strictObject({ operationId: idSchema }),
            invoke: ({ context, value, signal }) => service.reconcile({ context, ...value }, { signal }) }),
    ];
}
