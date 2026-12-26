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

/** The wrapped save form names the local state `state`; the service calls it `localState`. */
function localSettings({ value: { state, ...settings } }: { value: Extract<z.infer<typeof saveCampaignLocallySchema>, { campaign: unknown }> }) {
    return { ...settings, ...(state ? { localState: state } : {}) };
}

export function campaignReadDefinitions({ services }: { services: OwnerServices }) {
    const id = z.strictObject({ id: resourceId.describe('Saved campaign ID from the campaign list.') });
    return [
        { ...serviceDefinition({ name: 'om_campaigns_list', capability: `List saved campaigns and their recorded deployment status.
Use when: You want to browse campaigns or find a campaign ID or deployment operation ID.
Don't use when: You know the ID and want the configuration for one campaign — use om_campaigns_get instead.
Arguments: Use cursor from the previous page to continue listing.
Returns: A page of campaign summaries in items. Use id for a detail lookup or deploymentOperationId for reconciliation.
Side effects: None; read-only.
Fails when: The campaign listing is cancelled (cancelled) or the page query cannot be parsed (invalid_input)`, schema: pageQuerySchema, policy: 'read', ownerRoute: 'campaigns', outputSchema: routes.campaigns.schema,
            invoke: ({ context, value: query, signal }) => readCampaigns({ context, services, query }, { signal }) }),
            search: { keywords: ['ads set up', 'campaign list', 'planned ads'],
                queries: ['What ads have I set up so far?', 'Which campaigns have I saved?'] } },
        { ...serviceDefinition({ name: 'om_campaigns_get', capability: `Read the saved settings and deployment summary for one campaign.
Use when: You want to inspect a specific campaign's settings, local revision or recorded platform deployment.
Don't use when: You still need to find a campaign ID — use om_campaigns_list instead.
Arguments: Pass the id found in the campaign list.
Returns: A campaign detail object. Use revision before changing a draft and deploymentOperationId for remote reconciliation when present.
Side effects: None; read-only.
Fails when: The campaign cannot be found in the active workspace (forbidden)`, schema: id, policy: 'read', ownerRoute: 'campaign', outputSchema: routes.campaign.schema,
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
        capability: `Save a campaign plan locally without sending it to an ad platform.
Use when: You want to keep a draft or save new ads as paused for later work.
Don't use when: You explicitly want to create the campaign on an ad platform and keep it paused — use om_campaign_deploy_paused instead.
Arguments: A bare campaign saves a draft. To save it as paused, pass state paused with campaign and an optional dailySpendCap. To keep a target cost per lead or a brand offer, pass campaign with targetCostPerLead or offer (the offer name from om_brand_confirmed), with or without state. Use owned Media IDs and their digest for images. Include ad copy in each ad's headline, primaryText, description and callToAction. Each target takes exactly one of dailyBudget or lifetimeBudget where supported. A lifetime budget can be spent in one day, so it counts in full against the spend cap. For a leads campaign using a native form, pass its formId, pageId and formName from om_lead_forms_list in the destination’s nativeLeadForm. To exclude a saved workspace audience, choose it from om_audience_segments_list and pass its segmentId, revision and name as savedAudienceExclusion on the selected target.
Returns: The local campaign record with campaignId, campaign data and revision when available. Read it before making further edits.
Side effects: Stores the plan in the workspace. Nothing is sent to the ad platform and no budget is spent.
Fails when: A plan or target is invalid (invalid_input), the plan is already saved, or a supplied image has changed (conflict)`,
        policy: 'write', sideEffects: 'local-record', schema: saveCampaignLocallySchema,
        invoke: ({ context, value, signal }) => service.saveLocal({ context, ...('campaign' in value
            ? localSettings({ value })
            : { campaign: value }) }, { signal }) }),
        search: { keywords: ['keep draft', 'new campaign', 'save ad', 'paused'],
            queries: ['Keep this new ad as a draft.', 'Can you save this campaign for later?'] } };
    return [
        { ...save, async preflight({ context, input, signal }) {
            if (!addons) return { ok: true, value: undefined };
            const campaign = parseBoundary({ schema: saveCampaignLocallySchema, input });
            if (!campaign.ok) return campaign;
            if ('campaign' in campaign.value && campaign.value.state) return { ok: true, value: undefined };
            const { targets } = 'campaign' in campaign.value ? campaign.value.campaign : campaign.value;
            const catalog = await readAddonCatalog({ context: scopedReadContext({ context }), addons, kind: 'agent-plugin' }, { signal });
            if (!catalog.ok) return catalog;
            const pluginIds = new Set(catalog.value.filter(addon => addon.kind === 'agent-plugin').map(addon => addon.id));
            if (targets.some(target => !pluginIds.has(target.pluginId))) return localFailure({ code: 'invalid_input',
                message: 'Unknown targets.pluginId. Choose an installed agent plugin ID from addons_list. Put the saved connection ID from integrations_list in targets.connectionId.' });
            return { ok: true, value: undefined };
        } },
        { ...serviceDefinition({ name: 'om_campaign_get_local', capability: `Read the local plan for a saved campaign before editing it.
Use when: You need the full draft or paused configuration and its current revision.
Don't use when: You want the recorded deployment status — use om_campaigns_get instead.
Arguments: Use the campaignId from the saved campaign or list. Treat an omitted revision as 0.
Returns: The local campaign record or null. Use its campaign and revision when preparing an update.
Side effects: None; read-only.
Fails when: The local plan retrieval is cancelled (cancelled) or the campaign store is unavailable (unavailable)`, policy: 'read', schema: z.strictObject({ campaignId: idSchema.describe('Workspace campaign ID from the campaign list or save result.') }),
            invoke: ({ context, value, signal }) => service.getLocal({ context, ...value }, { signal }) }),
            search: { keywords: ['draft campaign settings', 'saved revision', 'local campaign configuration'],
                queries: ['What\'s saved in my draft campaign?', 'Show me the latest version before we edit it.'] } },
        ...campaignEditDefinitions({ service }),
        { ...serviceDefinition({ name: 'om_campaign_create_paused', bindOperationId: true, capability: `Create a paused test campaign in the local sandbox.
Use when: You need a sandbox fixture with a test objective, placements and known creative.
Don't use when: You want to send a real plan to the ad platform — use om_campaign_deploy_paused instead.
Arguments: Use accountId sandbox-account, connectionId sandbox-campaigns and the sandbox-creative ID and digest from the example. The host supplies operationId.
Returns: A creation receipt with campaignId, desiredState, observedState and operationId. Use the verified paused evidence to request an approval review.
Side effects: Creates a local campaign fixture and its durable evidence. It never creates real platform ads.
Fails when: The creative digest changed (conflict), a creative is unavailable in scope (forbidden), or the saved record cannot be read back (unavailable)`, policy: 'write', sideEffects: 'local-record', schema: z.strictObject({ operationId: idSchema.describe('Stable operation ID for sandbox creation.'), connectionId: idSchema.describe('Sandbox connection ID.'), accountId: idSchema.describe('Sandbox account ID.'), name: z.string().min(1).max(200).describe('Campaign title.'), objective: idSchema.describe('Sandbox campaign objective.'), creativeIds: idSchema.array().min(1).max(100).describe('Creative IDs to include.'), creativeDigest: digestSchema.describe('Digest of the current creative set.'), placements: idSchema.array().min(1).max(100).describe('Placement identifiers for the sandbox fixture.') }),
            async invoke({ context, value: draft, signal }) {
                const created = await service.createPaused({ context, draft }, { signal });
                return created.ok ? { ok: true, value: { ...created.value, operationId: draft.operationId } } : created;
            } }),
            search: { keywords: ['sandbox fixture', 'pretend campaign', 'test paused'],
                queries: ['Can you make a paused test campaign in the sandbox?', 'Create a fake campaign for this test.'] } },
        { ...serviceDefinition({ name: 'om_campaign_propose_launch', capability: `Prepare a sandbox campaign launch proposal for exact approval.
Use when: You have verified that the test campaign is paused and want to review flight dates and expected spend.
Don't use when: You need to create the paused sandbox campaign first — use om_campaign_create_paused instead.
Arguments: Use the campaignId from sandbox creation and provide the flight window, time zone and projected monetary exposure.
Returns: A launch proposal with operations and exact arguments. Use the proposal's operationId to identify the review.
Side effects: Saves proposal evidence. A proposal alone never starts ads or dispatches spend.
Fails when: The flight already ended (expired) or paused creation or creative evidence changed (conflict)`, policy: 'write', schema: z.strictObject({ campaignId: idSchema.describe('ID of the verified paused sandbox campaign.'), flight: z.strictObject({ window: timeWindowSchema.describe('Planned start and end instants.'), expectedExposure: moneySchema.describe('Expected monetary exposure for the full flight.'), timezone: idSchema.describe('Time zone used for the planned schedule.') }).describe('Flight dates and exposure to review.') }),
            invoke: ({ context, value, signal }) => service.proposeLaunch({ context, ...value }, { signal }) }),
            search: { keywords: ['campaign launch', 'launch a campaign', 'prepare launch', 'launch proposal', 'flight dates', 'expected spend', 'go live'],
                queries: ['Get this campaign ready to go live next Friday.', 'Can we launch the new ads next week?'] } },
        { ...serviceDefinition({ name: 'om_campaign_reconcile', capability: `Check how a sandbox campaign operation ended and save its readback.
Use when: An earlier sandbox creation or launch returned an uncertain outcome or needs confirmation.
Don't use when: You need to check real platform deployment or activation — use om_campaign_reconcile_deployment instead.
Arguments: Use the operationId returned by sandbox creation or the launch proposal.
Returns: A receipt with operationId and status. Pending or unknown means evidence is incomplete.
Side effects: Reads the provider state and may append local observations and settle the job. It does not send the campaign again.
Fails when: The operation is unavailable in this workspace (forbidden) or the evidence identifies a different campaign (conflict)`, policy: 'read', schema: z.strictObject({ operationId: idSchema.describe('Sandbox campaign operation ID to reconcile.') }),
            invoke: ({ context, value, signal }) => service.reconcile({ context, ...value }, { signal }) }),
            search: { keywords: ['launch progress', 'reconcile', 'did it go through'],
                queries: ['Did that campaign launch actually go through?', 'Can you check what happened when we tried to launch it?'] } },
    ];
}

function campaignEditDefinitions({ service }: { service: CampaignService }): OmToolDefinition[] {
    const outputSchema = campaignEditReceiptSchema;
    const sideEffects = 'local-record' as const;
    return [
        { ...serviceDefinition({ name: 'om_campaign_update', capability: `Edit the saved name, creative, timing or budget of an unsent campaign.
Use when: You want to change an existing local draft or paused plan while keeping the same campaign ID.
Don't use when: The campaign was already sent and you need a modifiable copy — use om_campaign_duplicate instead.
Arguments: Read campaignId and revision first. patch.ads replaces all ads, so include each ad to keep with its image, URL and copy. A daily cap requires a local paused plan. patch.targetCostPerLead and patch.offer keep their saved values when left out; pass null to clear one. The target is shown beside actual cost per lead and never pauses or limits spend.
Returns: A receipt with campaignId, revision and localState. Use its revision for subsequent edits.
Side effects: Changes the local campaign plan. No ad platform update or spend is triggered.
Fails when: The campaign was sent or changed (conflict), or the patch requests a daily cap on a non-paused draft (invalid_input)`,
            schema: updateCampaignSchema, policy: 'write', sideEffects, outputSchema,
            invoke: ({ context, value, signal }) => service.updateLocal({ context, ...value }, { signal }) }),
            search: { keywords: ['change headline', 'edit ad copy', 'unsent ad', 'edit campaign budget'],
                queries: ['Change the headline on my unsent ad.', 'Can you edit the image and link in my campaign draft?'] } },
        { ...serviceDefinition({ name: 'om_campaign_duplicate', capability: `Make a new local copy of a saved campaign.
Use when: You want to reuse an existing campaign's setup and revise a separate copy.
Don't use when: You need to change the original unsent campaign — use om_campaign_update instead.
Arguments: Use the source campaignId. If name is absent, the source title gains a copy suffix.
Returns: A receipt with the new campaignId, revision and localState. Use the new ID to inspect or edit the copy.
Side effects: Saves a separate local copy. The original campaign and its delivery state are left as they were.
Fails when: The source campaign is out of scope (forbidden) or the copy reuses the source operation identity (conflict)`,
            schema: duplicateCampaignSchema, policy: 'write', sideEffects, outputSchema,
            invoke: ({ context, value, operationId, signal }) => service.duplicateLocal({ context, ...value, operationId: operationId ?? '' }, { signal }) }),
            search: { keywords: ['copy ad campaign', 'duplicate', 'clone'],
                queries: ['Make a copy of my summer campaign.', 'Can you duplicate this campaign so I can edit the copy?'] } },
        { ...serviceDefinition({ name: 'om_campaign_delete', capability: `Permanently delete one unsent local campaign.
Use when: You are the owner and want to remove a draft or paused plan that was never sent.
Don't use when: You want to stop delivery of a campaign that was sent — use om_campaign_pause instead.
Arguments: Use the campaignId and current revision from the saved draft. Review the campaign title before confirming.
Returns: A receipt with the deleted campaignId and last revision.
Side effects: Removes the local plan permanently. It does not remove any ad platform campaign.
Fails when: The campaign was already sent or its revision changed (conflict), or it is unavailable in scope (forbidden)`,
            schema: campaignRefSchema, policy: 'destructive', ownerOnly: true, sideEffects, outputSchema,
            async prepareReview({ context, value, signal }) {
                const checked = await service.checkLocalEdit({ context, ...value }, { signal });
                return checked.ok ? workspaceItemReview({ title: 'Delete this campaign permanently?', name: checked.value.campaign.name, kind: 'Campaign' }) : checked;
            },
            invoke: ({ context, value, signal }) => service.deleteLocal({ context, ...value }, { signal }) }),
            search: { keywords: ['remove draft campaign', 'delete unsent ad', 'permanent deletion'],
                queries: ['Delete my old campaign draft.', 'Can you get rid of the draft I left paused?'] } },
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
        capability: `Pause a campaign that has already been sent to an ad platform.
Use when: You want a specific deployed campaign to stop serving and stop adding spend.
Don't use when: You need to block dispatch for the entire ad account — use om_halt_account instead.
Arguments: Use the local campaignId from om_campaigns_list. Resume under the separately reviewed om_campaign_activate flow.
Returns: A status of paused or unknown, the campaignId and the number of remote campaigns. Verify unknown results.
Side effects: Requests a remote pause for the campaign. The operation does not activate campaigns or raise budget.
Fails when: The campaign has no remote deployment (conflict) or its platform connection is no longer available in the workspace (forbidden)`,
        schema: z.strictObject({ campaignId: idSchema.describe('Workspace campaign ID from the campaign list or save result.') }),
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
