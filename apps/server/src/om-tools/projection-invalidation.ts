import { campaignActivationName, localAccessSetTool, type CallContext } from '@open-marketing/contracts';
import type { ToolOperationStore } from '../tool-operations.js';
import type { StoredToolOperation } from '../om-tool-types.js';

export type WorkspaceProjection = 'campaigns' | 'brand' | 'local-access' | 'media' | 'language' | 'assistant-settings';
const completedWrites = new Map<string, WorkspaceProjection>([
    [localAccessSetTool, 'local-access'], ['om_brand_save_draft', 'brand'], ['om_brand_confirm', 'brand'],
    ['om_workspace_language_set', 'language'], ['om_assistant_settings_set', 'assistant-settings'],
]);
const campaignWrites = new Set(['om_campaign_create_paused', 'om_campaign_save_local', 'om_campaign_deploy_paused',
    'om_campaign_update', 'om_campaign_duplicate', 'om_campaign_delete', 'om_campaign_pause', campaignActivationName, 'om_campaign_reconcile_deployment']);
const mediaWrites = new Set(['media_import_from_url', 'om_media_import', 'om_media_update_details', 'om_media_trash', 'om_media_restore']);

/** A completed media write, or any tool whose result says it saved a file to the Media library (approved generations). */
function savedMedia(required: { name: string; state: StoredToolOperation['state'] }): boolean {
    if (required.state.status !== 'completed') return false;
    const output = required.state.output;
    return mediaWrites.has(required.name) || (output !== null && typeof output === 'object' && !Array.isArray(output) && output.saved === 'media-library');
}

/** Notify after committed tool receipts, including work done outside the mounted browser. */
export function withProjectionInvalidation(required: { store: ToolOperationStore;
    changed(input: { context: CallContext; projection: WorkspaceProjection }): void }): ToolOperationStore {
    return { ...required.store, async save(input) {
        const { name } = input.operation.call;
        const { status } = input.operation.state;
        const saved = await required.store.save(input);
        if (!saved.ok) return saved;
        const projection = status === 'completed' ? completedWrites.get(name) : undefined;
        if (projection) required.changed({ context: input.context, projection });
        if ((status === 'completed' && campaignWrites.has(name)) || (status === 'cancelled' && name === 'om_campaign_deploy_paused'))
            required.changed({ context: input.context, projection: 'campaigns' });
        if (savedMedia({ name, state: input.operation.state })) required.changed({ context: input.context, projection: 'media' });
        return saved;
    } };
}
