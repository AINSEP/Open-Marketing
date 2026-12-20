import { idSchema, pageQuerySchema, timeWindowSchema, digestSchema, moneySchema, parseBoundary } from '@open-marketing/contracts';
import { resourceId } from '../om-tool-schema.js';
import { z } from 'zod';
import { readAddonCatalog, type AddonToolDependencies } from '../addon-tools.js';
import { readCampaign, readCampaigns, type OwnerServices } from '../inbound/owner.js';
import { routes } from '../cli/http.js';
import { localFailure } from '../composition/local-auth.js';
import { campaignEditReceiptSchema, campaignRefSchema, duplicateCampaignSchema, saveCampaignLocallySchema, updateCampaignSchema, type CampaignService } from '@open-marketing/campaigns';
import type { OmToolDefinition } from '../om-tool-types.js';
import type { OmFeatureServices } from './feature-services.js';
import type { CallContext } from '@open-marketing/contracts';
import { serviceDefinition, scopedReadContext, workspaceItemReview } from './service-definition.js';

export function campaignReadDefinitions({ services }: { services: OwnerServices }) {
    const id = z.strictObject({ id: resourceId });
    return [
        { ...serviceDefinition({ name: 'om_campaigns_list', capability: 'Show your saved campaigns. Includes deployment statuses and operation IDs', schema: pageQuerySchema, policy: 'read', ownerRoute: 'campaigns', outputSchema: routes.campaigns.schema,
            invoke: ({ context, value: query, signal }) => readCampaigns({ context, services, query }, { signal }) }),
            search: { keywords: ['ads set up', 'campaign list', 'planned ads'],
                queries: ['What ads have I set up so far?', 'Which campaigns have I saved?'] } },
        { ...serviceDefinition({ name: 'om_campaigns_get', capability: 'Open a saved campaign. Includes settings, revision and deployment status', schema: id, policy: 'read', ownerRoute: 'campaign', outputSchema: routes.campaign.schema,
            invoke: async ({ context, value, signal }) => {
                const found = await readCampaign({ context, services, campaignId: value.id }, { signal });
                if (!found.ok) return found;
                return found.value ? { ok: true, value: found.value } : localFailure({ code: 'forbidden', message: 'Campaign unavailable in scope' });
            } }),
            search: { keywords: ['campaign details', 'ad settings', 'deployment status'],
                queries: ['Show me the settings for the summer campaign.', 'What\'s in that campaign?'] } },
    ];
}

/** Paused creation and launch proposal use owning campaign workflows. Launch requires the
 * verified safety/outbox binding (I-2), so no second generic card wraps its existing approval.
 */
export function campaignDefinitions(required: { campaignWorkflow?: CampaignService; addons?: AddonToolDependencies }): OmToolDefinition[] {
    const service = required.campaignWorkflow;
    if (!service) return [];
    const addons = required.addons?.addons;
    const save = { ...serviceDefinition({ name: 'om_campaign_save_local',
        capability: 'Save a campaign only here, without sending or spending. For “save it paused” use {state:"paused",campaign:{...},dailySpendCap?}. Images and links can be left out until sending. If images are supplied, use owned Media IDs and their digest. Targets may be empty for local Paused. For changes to a saved campaign, read its revision and use om_campaign_update. A bare campaign input saves a Draft. Whenever you write ad copy, save it on each ad as headline, primaryText, description and callToAction (learn_more, shop_now, sign_up, contact_us, book_now, download, subscribe or get_quote) so the user sees the whole ad in Campaigns',
        policy: 'write', sideEffects: 'local-record', schema: saveCampaignLocallySchema,
        invoke: ({ context, value, signal }) => service.saveLocal({ context, ...('state' in value
            ? { campaign: value.campaign, localState: value.state, dailySpendCap: value.dailySpendCap }
            : { campaign: value }) }, { signal }) }),
        search: { keywords: ['keep draft', 'new campaign', 'save ad', 'paused'],
            queries: ['Keep this new ad as a draft.', 'Can you save this campaign for later?'] } };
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
        { ...serviceDefinition({ name: 'om_campaign_get_local', capability: 'Show the saved setup for a campaign before you edit or copy it. A missing revision means 0', policy: 'read', schema: z.strictObject({ campaignId: idSchema }),
            invoke: ({ context, value, signal }) => service.getLocal({ context, ...value }, { signal }) }),
            search: { keywords: ['draft campaign settings', 'saved revision'],
                queries: ['What\'s saved in my draft campaign?', 'Show me the latest version before we edit it.'] } },
        ...campaignEditDefinitions({ service }),
        { ...serviceDefinition({ name: 'om_campaign_create_paused', bindOperationId: true, capability: 'Create a paused test campaign in the sandbox. For actual campaigns and images, use om_campaign_save_local with state:"paused"', policy: 'write', sideEffects: 'local-record', schema: z.strictObject({ operationId: idSchema, connectionId: idSchema, accountId: idSchema, name: z.string().min(1).max(200), objective: idSchema, creativeIds: idSchema.array().min(1).max(100), creativeDigest: digestSchema, placements: idSchema.array().min(1).max(100) }),
            async invoke({ context, value: draft, signal }) {
                const created = await service.createPaused({ context, draft }, { signal });
                return created.ok ? { ok: true, value: { ...created.value, operationId: draft.operationId } } : created;
            } }),
            search: { keywords: ['sandbox fixture', 'pretend campaign', 'test paused'],
                queries: ['Can you make a paused test campaign in the sandbox?', 'Create a fake campaign for this test.'] } },
        { ...serviceDefinition({ name: 'om_campaign_propose_launch', capability: 'Prepare a campaign launch for approval', policy: 'write', schema: z.strictObject({ campaignId: idSchema, flight: z.strictObject({ window: timeWindowSchema, expectedExposure: moneySchema, timezone: idSchema }) }),
            invoke: ({ context, value, signal }) => service.proposeLaunch({ context, ...value }, { signal }) }),
            search: { keywords: ['launch a campaign, proposal, flight dates, expected spend', 'go live', 'start ads'],
                queries: ['Get this campaign ready to go live next Friday.', 'Can we launch the new ads next week?'] } },
        { ...serviceDefinition({ name: 'om_campaign_reconcile', capability: 'Check what happened to a campaign launch', policy: 'read', schema: z.strictObject({ operationId: idSchema }),
            invoke: ({ context, value, signal }) => service.reconcile({ context, ...value }, { signal }) }),
            search: { keywords: ['launch progress', 'reconcile', 'did it go through'],
                queries: ['Did that campaign launch actually go through?', 'Can you check what happened when we tried to launch it?'] } },
    ];
}

function campaignEditDefinitions({ service }: { service: CampaignService }): OmToolDefinition[] {
    const outputSchema = campaignEditReceiptSchema;
    const sideEffects = 'local-record' as const;
    return [
        { ...serviceDefinition({ name: 'om_campaign_update', capability: 'Change a saved Draft or Paused campaign that was not sent. Read the campaign first for campaignId and revision. patch.ads replaces every ad, so keep each ad’s image, link and copy. Nothing is sent or spent. Whenever you write ad copy, save it on each ad as headline, primaryText, description and callToAction (learn_more, shop_now, sign_up, contact_us, book_now, download, subscribe or get_quote) so the user sees the whole ad in Campaigns',
            schema: updateCampaignSchema, policy: 'write', sideEffects, outputSchema,
            invoke: ({ context, value, signal }) => service.updateLocal({ context, ...value }, { signal }) }),
            search: { keywords: ['change headline', 'edit ad copy', 'unsent ad'],
                queries: ['Change the headline on my unsent ad.', 'Can you edit the image and link in my campaign draft?'] } },
        { ...serviceDefinition({ name: 'om_campaign_duplicate', capability: 'Make a new local copy of the saved campaign with its current settings. Nothing is sent or started',
            schema: duplicateCampaignSchema, policy: 'write', sideEffects, outputSchema,
            invoke: ({ context, value, operationId, signal }) => service.duplicateLocal({ context, ...value, operationId: operationId ?? '' }, { signal }) }),
            search: { keywords: ['copy ad campaign', 'duplicate', 'clone'],
                queries: ['Make a copy of my summer campaign.', 'Can you duplicate this campaign so I can edit the copy?'] } },
        { ...serviceDefinition({ name: 'om_campaign_delete', capability: 'Permanently delete a saved campaign that was not sent. This cannot be undone',
            schema: campaignRefSchema, policy: 'destructive', ownerOnly: true, sideEffects, outputSchema,
            async prepareReview({ context, value, signal }) {
                const checked = await service.checkLocalEdit({ context, ...value }, { signal });
                return checked.ok ? workspaceItemReview({ title: 'Delete this campaign permanently?', name: checked.value.campaign.name, kind: 'Campaign' }) : checked;
            },
            invoke: ({ context, value, signal }) => service.deleteLocal({ context, ...value }, { signal }) }),
            search: { keywords: ['remove draft campaign', 'delete unsent ad'],
                queries: ['Delete my old campaign draft.', 'Can you get rid of the paused campaign I never launched?'] } },
    ];
}

const pauseOutputSchema = z.strictObject({ campaignId: idSchema, status: z.enum(['paused', 'unknown']), remoteCampaigns: z.int().min(1).max(100) });

/** Pause a sent campaign at its ad platform. It only reduces spend, so it can never start ads;
 * a chat request still needs the owner's exact one-time answer, like `om_halt_account`.
 * Resuming is the existing reviewed launch (`om_campaign_activate`), which keeps its spend card.
 */
export function campaignPauseDefinitions({ services, context }: { services: Pick<OmFeatureServices, 'campaignPause' | 'campaignWorkflow'>; context: CallContext }): OmToolDefinition[] {
    const pause = services.campaignPause;
    const workflow = services.campaignWorkflow;
    if (!pause) return [];
    const exactApproval = context.principal.kind === 'agent' ? true as const : undefined;
    return [{ ...serviceDefinition({ name: 'om_campaign_pause', bindOperationId: true, policy: 'write', sideEffects: 'external-stop', outputSchema: pauseOutputSchema,
        capability: 'Pause a campaign that was already sent to an ad platform. It only stops spending and never turns ads on; to turn it back on use om_campaign_activate, which asks for approval',
        schema: z.strictObject({ campaignId: idSchema }),
        async prepareReview({ context: reviewContext, value, signal }) {
            const found = await workflow?.getLocal({ context: reviewContext, campaignId: value.campaignId }, { signal });
            if (found && !found.ok) return found;
            return workspaceItemReview({ title: 'Pause this campaign at the ad platform?', name: found?.value?.campaign.name ?? value.campaignId, kind: 'Campaign' });
        },
        invoke: ({ context: callContext, value, operationId, signal }) => pause({ context: callContext, campaignId: value.campaignId, operationId: operationId ?? '' }, { signal }) }),
        search: { keywords: ['pause ads', 'stop spending', 'turn off live campaign'],
            queries: ['Can you pause my live campaign?', 'Stop spending on this ad campaign for now.'] },
        exactApproval }];
}
