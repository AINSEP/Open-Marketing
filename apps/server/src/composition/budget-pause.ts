/** Binds the automatic budget pause to the saved account, campaign and notification-link readers. */
import { sendTextNotification } from '@jini-ai/integrations/webhooks';
import { budgetAlertSettingsSchema, capabilityCatalog, parseBoundary } from '@open-marketing/contracts';
import type { BudgetAlertSettings, CallContext, CallOptions, CampaignKey, Outcome } from '@open-marketing/contracts';
import type { CampaignRepoPort } from '@open-marketing/campaigns';
import { appendAlerts, readPauseOnBudget, runBudgetPause, writePauseOnBudget, type BudgetPausePayload } from '../alerts/index.js';
import { alertFailure } from '../alerts/rules.js';
import type { Integrations } from '../integrations.js';
import { readCampaignPacing, type bindAlerts } from './alerts.js';
import type { bindAgentPluginBackends, CampaignStopTarget } from './agent-plugin-backends.js';

/** Sealed-storage name of the user's notification link. */
const LINK_ID = 'om-budget-alerts';
const cutOutput = capabilityCatalog['campaign.cut.v1'].output;

export type BudgetPauseDependencies = Parameters<typeof bindAlerts>[0] & {
    integrations: Pick<Integrations, 'hostSecret' | 'setHostSecret'>;
    campaigns: Pick<CampaignRepoPort, 'list'>;
    deployedCampaign(input: { context: CallContext; campaignId: string }): Promise<Outcome<readonly CampaignStopTarget[]>>;
    pause: ReturnType<typeof bindAgentPluginBackends>['pauseCampaign'] | undefined;
    /** Tests inject a fake; the product posts through Jini's Slack/Discord sender. */
    send?: typeof sendTextNotification;
};

/** Jini owns which links are accepted; a fake transport checks one without any request. */
async function supportedLink({ url }: { url: string }): Promise<boolean> {
    return sendTextNotification({ url, text: 'check' }, { fetch: async () => new Response(null) }).then(() => true, () => false);
}

/** The saved Open Marketing name for a remote campaign, or null when it was made elsewhere.
 * @complexity At most 100 saved campaigns and one deployment read each. */
async function campaignName(required: BudgetPauseDependencies & { context: CallContext; campaign: CampaignKey }): Promise<string | null> {
    const { context, campaign } = required;
    const page = await required.campaigns.list({ context, query: { limit: 100 } });
    if (!page.ok) return null;
    for (const record of page.value.items) {
        const saved = 'campaignId' in record ? { campaignId: record.campaignId, name: record.campaign.name }
            : { campaignId: record.receipt.campaignId, name: record.draft.name };
        const targets = await required.deployedCampaign({ context, campaignId: saved.campaignId });
        if (targets.ok && targets.value.some(target => target.accountId === campaign.accountId && target.campaignId === campaign.vendorCampaignId)) return saved.name;
    }
    return null;
}

async function settings(required: BudgetPauseDependencies & { context: CallContext }): Promise<Outcome<BudgetAlertSettings>> {
    const link = await required.integrations.hostSecret({ context: required.context, id: LINK_ID });
    if (!link.ok) return link;
    return parseBoundary({ schema: budgetAlertSettingsSchema, input: { pauseOnAlert: await readPauseOnBudget(required), linkConfigured: link.value !== null } });
}

/** Changing the switch never touches the link. */
async function setSwitch(required: BudgetPauseDependencies & { context: CallContext; pauseOnAlert: boolean }): Promise<Outcome<BudgetAlertSettings>> {
    await writePauseOnBudget({ context: required.context, unit: required.unit, enabled: required.pauseOnAlert });
    return settings(required);
}

/** An unsupported link is refused and the saved one stays; null removes it. */
async function setLink(required: BudgetPauseDependencies & { context: CallContext; notificationLink: string | null }): Promise<Outcome<BudgetAlertSettings>> {
    const { context, notificationLink } = required;
    if (notificationLink !== null && !await supportedLink({ url: notificationLink }))
        return alertFailure({ code: 'invalid_input', message: 'Only Slack (https://hooks.slack.com/services/...) and Discord (https://discord.com/api/webhooks/...) links work' });
    const saved = await required.integrations.setHostSecret({ context, id: LINK_ID, value: notificationLink });
    return saved.ok ? settings(required) : saved;
}

/** Inert until the worker or a settings request calls it.
 * @example const budget = bindBudgetPause({ ...alertDependencies, integrations, campaigns, deployedCampaign, pause }) */
export function bindBudgetPause(required: BudgetPauseDependencies) {
    const send = required.send ?? sendTextNotification;
    return {
        get: (input: { context: CallContext }) => settings({ ...required, ...input }),
        setSwitch: (input: { context: CallContext; pauseOnAlert: boolean }) => setSwitch({ ...required, ...input }),
        setLink: (input: { context: CallContext; notificationLink: string | null }) => setLink({ ...required, ...input }),
        run: (input: { context: CallContext; payload: BudgetPausePayload; operationId: string }, options?: CallOptions) => runBudgetPause({ ...input,
            now: required.clock.now({}), ports: {
                enabled: ({ context }) => readPauseOnBudget({ ...required, context }),
                read: ({ context, campaign }) => readCampaignPacing({ ...required, context, campaign }, options),
                pause: async ({ context, campaign, connectionId, operationId }) => {
                    const result = await required.pause?.({ context, pluginId: campaign.pluginId, operationId,
                        connection: { connectionId, accountId: campaign.accountId }, entityId: campaign.vendorCampaignId }, options);
                    const observed = cutOutput.safeParse(result?.ok ? result.value : undefined);
                    return observed.success && observed.data.status === 'observed' && observed.data.configured === 'paused';
                },
                name: ({ context, campaign }) => campaignName({ ...required, context, campaign }),
                record: ({ context, candidate }) => appendAlerts({ ...required, context, candidates: [candidate] }),
                notify: async ({ context, text }) => {
                    const link = await required.integrations.hostSecret({ context, id: LINK_ID });
                    if (link.ok && link.value !== null) await send({ url: link.value, text });
                },
            } }),
    };
}
