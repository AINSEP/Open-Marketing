import { z } from 'zod';
import type { PluginActivationRepoPort } from '@jini-ai/plugins/host';
import type { CallContext } from '@open-marketing/contracts';
import type { CredentialSqlPort } from '@open-marketing/credentials';

/** Foreign Jini repository ABI is bound to one host workspace; reads validate persisted row shape. */
export function activationRepository(required: { db: CredentialSqlPort; context: CallContext }): PluginActivationRepoPort {
    const workspaceId = required.context.scope.workspaceId;
    function assertWorkspace(input: { workspaceId: string }): void { if (input.workspaceId !== workspaceId) throw new Error('Activation scope mismatch'); }
    return {
        async getActivation(input) { assertWorkspace(input); return (await this.listAll({})).find(row => row.pluginId === input.pluginId) ?? null; },
        async save(record) {
            assertWorkspace(record);
            await required.db.query({ text: 'INSERT INTO addon_plugin_activation (workspace_id,plugin_id,version,enabled,updated_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT(workspace_id,plugin_id) DO UPDATE SET version=excluded.version,enabled=excluded.enabled,updated_at=excluded.updated_at',
                values: [workspaceId, record.pluginId, record.version, Number(record.enabled), record.updatedAt] });
        },
        async deleteActivation(input) { assertWorkspace(input); await required.db.query({ text: 'DELETE FROM addon_plugin_activation WHERE workspace_id=$1 AND plugin_id=$2', values: [workspaceId, input.pluginId] }); },
        async listAll() {
            const result = await required.db.query({ text: 'SELECT plugin_id,version,enabled,updated_at FROM addon_plugin_activation WHERE workspace_id=$1 LIMIT 1001', values: [workspaceId] });
            if (result.rows.length > 1000) throw new RangeError('Activation cap');
            return result.rows.map(row => ({ pluginId: z.string().parse(row.plugin_id), workspaceId, version: z.string().parse(row.version),
                enabled: z.union([z.literal(0), z.literal(1)]).parse(row.enabled) === 1, updatedAt: z.string().parse(row.updated_at) }));
        },
    };
}
