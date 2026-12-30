import type { Scope } from '@open-marketing/contracts';
import type { WorkspaceSqlDatabase } from '@open-marketing/workspaces';
import { z } from 'zod';

/** Persist the trusted local scope using the workspaces adapter, once. A different owner for the
 * same UUID is rejected; a restart cannot silently change workspace ownership.
 * Native/row failures propagate to the typed boot boundary. @complexity O(1) indexed queries.
 */
export async function provisionWorkspace(required: { database: WorkspaceSqlDatabase; scope: Scope }): Promise<void> {
    await required.database.transaction({ work: async ({ session }) => {
        await session.query({ text: 'INSERT INTO workspace (owner_id, workspace_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
            values: [required.scope.ownerId, required.scope.workspaceId] });
        const result = await session.query({ text: 'SELECT owner_id, workspace_id FROM workspace WHERE workspace_id=$1 LIMIT 1', values: [required.scope.workspaceId] });
        z.tuple([z.strictObject({ owner_id: z.literal(required.scope.ownerId), workspace_id: z.literal(required.scope.workspaceId) })]).parse(result.rows);
    } });
}
