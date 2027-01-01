import { observeFailureCause } from '../failure-detail.js';
/** Binds the automatic budget pause to the saved account, campaign and notification-link readers. */
import { sendTextNotification } from '@jini-ai/integrations/webhooks';
import { budgetAlertSettingsSchema, capabilityCatalog, parseBoundary } from '@open-marketing/contracts';
import type { BudgetAlertSettings, CallContext, CallOptions, CampaignKey, Outcome } from '@open-marketing/contracts';
import type { CampaignRepoPort } from '@open-marketing/campaigns';
import { appendAlerts, readPauseOnBudget, runBudgetPause, writePauseOnBudget, readPauseSent, writePauseSent, type BudgetPausePayload, type BudgetPausePorts } from '../alerts/index.js';
import { alertFailure } from '../alerts/rules.js';
import type { Integrations } from '../integrations.js';
import { readCampaignPacing, type bindAlerts } from './alerts.js';
import { withDeadline } from './reporting.js';
import type { bindAgentPluginBackends, CampaignStopTarget } from './agent-plugin-backends.js';

/** Sealed-storage name of the user's notification link. */
const LINK_ID = 'om-budget-alerts';
const cutOutput = capabilityCatalog['campaign.cut.v1'].output;

export type BudgetPauseDependencies = Parameters<typeof bindAlerts>[0] & {
    integrations: Pick<Integrations, 'hostSecret' | 'setHostSecret'>;
    campaigns: Pick<CampaignRepoPort, 'list'>;
    deployedCampaign(input: { context: CallContext; campaignId: string }): Promise<Outcome<readonly CampaignStopTarget[]>>;
    pause: ReturnType<typeof bindAgentPluginBackends>['pauseCampaign'] | undefined;
    /** Tests inject a fake; the product posts through Jini's webhook sender. */
    send?: typeof sendTextNotification;
    notificationFetch?: typeof fetch;
};

/** Jini owns which links are accepted; a fake transport checks one without any request. */
async function supportedLink({ url }: { url: string }): Promise<boolean> {
    return sendTextNotification({ url, text: 'check' }, { allowAnyHttps: true, fetch: async () => new Response(null) }).then(() => true, () => /* This local probe only tests whether the notification URL is supported. */ false);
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
        return alertFailure({ code: 'invalid_input', message: 'Use a public HTTPS webhook link.' });
    const saved = await required.integrations.setHostSecret({ context, id: LINK_ID, value: notificationLink });
    return saved.ok ? settings(required) : saved;
}

/** Reads share the alert evaluator's deadline, so a hanging status call cannot hold the single worker. */
async function boundedRead(required: BudgetPauseDependencies & { context: CallContext; campaign: CampaignKey }, options?: CallOptions) {
    try { return await withDeadline({ schedule: required.schedule, work: ({ signal }) => readCampaignPacing(required, { ...options, signal }) }, options); }
    catch (error) {
        observeFailureCause({ ...required, operation: 'server.alerts.budget_pause_read', error }, { classOnly: true });
        return alertFailure({ code: 'unavailable', message: 'Campaign figures unavailable' });
    }
}

/** A sent pause is never cancelled. A slow one counts as unconfirmed here and is read back. */
async function boundedPause(required: BudgetPauseDependencies & Parameters<BudgetPausePorts['pause']>[0], options?: CallOptions): Promise<boolean> {
    const { context, campaign, connectionId, operationId } = required;
    let cancel = () => {};
    const slow = new Promise<undefined>(resolve => { cancel = required.schedule({ delayMs: 25000, callback: () => resolve(undefined) }); });
    try {
        const result = await Promise.race([required.pause?.({ context, pluginId: campaign.pluginId, operationId,
            connection: { connectionId, accountId: campaign.accountId }, entityId: campaign.vendorCampaignId }, options), slow]);
        const observed = cutOutput.safeParse(result?.ok ? result.value : undefined);
        return observed.success && observed.data.status === 'observed' && observed.data.configured === 'paused';
    } finally { cancel(); }
}

/** Without the guarded transport, delivery must fail closed. */
async function unavailableNotificationFetch(): Promise<Response> {
    throw new Error('Notification transport unavailable');
}

/** A message that could not be sent never undoes the pause; it is reported without the link or the text. */
async function notifyLink(required: BudgetPauseDependencies & { context: CallContext; send: typeof sendTextNotification; text: string }): Promise<void> {
    const { context, observer, send, text } = required;
    try {
        const link = await required.integrations.hostSecret({ context, id: LINK_ID });
        if (!link.ok) throw new Error(link.error.code);
        if (link.value !== null) await send({ url: link.value, text }, {
            allowAnyHttps: true,
            fetch: required.notificationFetch ?? unavailableNotificationFetch,
        });
    } catch (error) {
        observeFailureCause({ observer, context, operation: 'server.alerts.budget_pause_notify', error }, { classOnly: true });
    }
}

/** Inert until the worker or a settings request calls it.
 * @example const budget = bindBudgetPause({ ...alertDependencies, integrations, campaigns, deployedCampaign, pause }) */
export function bindBudgetPause(required: BudgetPauseDependencies) {
    const send = required.send ?? sendTextNotification;
    return {
        get: (input: { context: CallContext }) => settings({ ...required, ...input }),
        setSwitch: (input: { context: CallContext; pauseOnAlert: boolean }) => setSwitch({ ...required, ...input }),
        setLink: (input: { context: CallContext; notificationLink: string | null }) => setLink({ ...required, ...input }),
        run: (input: { context: CallContext; payload: BudgetPausePayload; operationId: string; email?: { senderConnectionId: string } }, options?: CallOptions) => runBudgetPause({ ...input,
            now: required.clock.now({}), ports: {
                enabled: ({ context }) => readPauseOnBudget({ ...required, context }),
                read: ({ context, campaign }) => boundedRead({ ...required, context, campaign }, options),
                pause: pauseInput => boundedPause({ ...required, ...pauseInput }, options),
                pauseSent: ({ context, operationId }) => readPauseSent({ ...required, context, operationId }),
                markPauseSent: ({ context, operationId }) => writePauseSent({ ...required, context, operationId }),
                name: ({ context, campaign }) => campaignName({ ...required, context, campaign }),
                record: ({ context, candidate }) => appendAlerts({ ...required, context, candidates: [candidate] }, { email: input.email }),
                notify: ({ context, text }) => notifyLink({ ...required, context, send, text }),
            } }),
    };
}
