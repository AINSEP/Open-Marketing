import { createPluginJobReads } from '../storage/plugin-job-reads.js';
import { z } from 'zod';
import { idSchema, parseBoundary, type CallContext, type CallOptions, type Outcome, type UnitOfWork } from '@open-marketing/contracts';
import { jobTenant } from '@open-marketing/jobs';
import { capabilityToolName } from './agent-plugin-backends.js';
import { localFailure } from './local-auth.js';

export const adPlanSchema = z.strictObject({ campaignId: idSchema, deploymentOperationId: idSchema }).nullable();
export type AdPlanLookup = { context: CallContext; pluginId: string; accountId: string; vendorAdId: string; vendorCampaignId: string };

/** Reuse the existing scoped job journal. The exact destination and the receipt must agree
 * on the account, the campaign, and the ad ID. Return only validated plan identifiers. */
export async function readAdPlan(required: AdPlanLookup & { unit: UnitOfWork }, options?: CallOptions): Promise<Outcome<z.infer<typeof adPlanSchema>>> {
    if (options?.signal?.aborted) return localFailure({ code: 'cancelled', message: 'Ad reporting cancelled' });
    try {
        const { rows } = await required.unit.transaction({ work: ({ session }) => createPluginJobReads({ session }).findAdPlans({
            tenantId: jobTenant(required), accountId: required.accountId, campaign: required.vendorCampaignId, ad: required.vendorAdId,
            tool: capabilityToolName({ pluginId: required.pluginId, capabilityId: 'campaign_deploy_paused' }),
        }) });
        if (rows.some(row => row.version !== 1)) return localFailure({ code: 'unavailable', message: 'Ad deployment linkage unavailable' });
        if (rows.length > 1) return localFailure({ code: 'conflict', message: 'More than one saved plan claims this ad' });
        return parseBoundary({ schema: adPlanSchema, input: rows[0] ? { campaignId: rows[0].campaignId, deploymentOperationId: rows[0].deploymentOperationId } : null });
    } catch { return localFailure({ code: 'unavailable', message: 'Ad deployment linkage unavailable' }); }
}
