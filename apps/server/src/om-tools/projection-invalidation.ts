import { campaignActivationName, type CallContext } from '@open-marketing/contracts';
import type { ToolOperationStore } from '../tool-operations.js';

export type WorkspaceProjection = 'campaigns' | 'brand';
const brandWrites = new Set(['om_brand_save_draft', 'om_brand_confirm']);
const campaignWrites = new Set(['om_campaign_create_paused', 'om_campaign_save_local', 'om_campaign_deploy_paused',
    'om_campaign_update', 'om_campaign_duplicate', 'om_campaign_delete', campaignActivationName, 'om_campaign_reconcile_deployment']);

/** Notify after committed tool receipts, including work done outside the mounted browser. */
export function withProjectionInvalidation(required: { store: ToolOperationStore;
    changed(input: { context: CallContext; projection: WorkspaceProjection }): void }): ToolOperationStore {
    return { ...required.store, async save(input) {
        const { name } = input.operation.call;
        const { status } = input.operation.state;
        const saved = await required.store.save(input);
        if (!saved.ok) return saved;
        if (status === 'completed' && brandWrites.has(name)) required.changed({ context: input.context, projection: 'brand' });
        if ((status === 'completed' && campaignWrites.has(name)) || (status === 'cancelled' && name === 'om_campaign_deploy_paused'))
            required.changed({ context: input.context, projection: 'campaigns' });
        return saved;
    } };
}
