import type { CampaignDependencies, CampaignRepoPort } from '@open-marketing/campaigns';
import { createSqlCampaignRepo, deployedCampaignConflict } from '@open-marketing/campaigns';
import type { ClockPort, IdPort, ObserverPort, Outcome, UnitOfWork } from '@open-marketing/contracts';
import { bindAgentPluginJobs } from './agent-plugin-backends.js';
import { localFailure } from './local-auth.js';

type EditGuard = NonNullable<CampaignDependencies['deployed']>;
export function bindCampaignEditGuard({ unit, campaignDeployments }: {
    unit: UnitOfWork; campaignDeployments: ReturnType<typeof bindAgentPluginJobs>['campaignDeployments'];
}): EditGuard {
    return async (input, optional) => {
        const { context, ...key } = input;
        const pending = await unit.transaction({ work: ({ session }) => session.query({ text: `SELECT 1 FROM server_tool_operations
            WHERE owner_id=$1 AND workspace_id=$2 AND status IN ('pending','dispatching')
            AND json_extract(payload,'$.call.name')='om_campaign_deploy_paused'
            AND json_extract(payload,'$.call.input.campaignId')=$3 LIMIT 1`,
        values: [context.scope.ownerId, context.scope.workspaceId, key.campaignId] }) });
        if (pending.rows.length) return localFailure({ code: 'conflict',
            message: 'This campaign is waiting for your approval to be sent. Cancel that first or wait for it to finish.' });
        const deployed = await campaignDeployments({ context, drafts: [key] }, optional);
        return deployed.ok ? { ok: true, value: deployed.value.length > 0 } : deployed;
    };
}

/** Bind the final guard and CAS to the same SQLite lease as send reservation and job enqueue.
 * Reads of Media and exact human approval happen before this transaction. */
export function bindCampaignEditRepo(required: { unit: UnitOfWork; repo: CampaignRepoPort; clock: ClockPort; ids: IdPort; observer: ObserverPort }): CampaignRepoPort {
    function guarded<T>(input: Parameters<CampaignRepoPort['deleteNeutral']>[0], options: {
        write(repo: CampaignRepoPort): Promise<Outcome<T>>; signal?: AbortSignal;
    }): Promise<Outcome<T>> {
        return required.unit.transaction({ work: async ({ session }) => {
            const repo = createSqlCampaignRepo({ db: session }, { observer: required.observer });
            const { context, campaignId } = input;
            const record = await repo.getNeutral({ context, campaignId }, options);
            if (!record.ok) return record;
            if (!record.value) return localFailure({ code: 'forbidden', message: 'Campaign unavailable in scope' });
            const { campaignDeployments } = bindAgentPluginJobs({ ...required, unit: session });
            const deployed = await bindCampaignEditGuard({ unit: session, campaignDeployments })({
                context, campaignId, draftOperationId: record.value.campaign.operationId,
            }, options);
            if (!deployed.ok) return deployed;
            return deployed.value ? deployedCampaignConflict() : options.write(repo);
        } });
    }
    return { ...required.repo,
        updateNeutral: (input, options) => guarded(input, { ...options, write: repo => repo.updateNeutral(input, options) }),
        deleteNeutral: (input, options) => guarded(input, { ...options, write: repo => repo.deleteNeutral(input, options) }),
    };
}
