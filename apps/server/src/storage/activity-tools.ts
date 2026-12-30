import { idSchema, type UnitOfWork } from '@open-marketing/contracts';
import type { ReadActivityTools } from '../inbound/studio-activity.js';

/** Select only the action identifier from the scoped operation snapshot, including archived operations. */
export function bindActivityTools({ unit }: { unit: UnitOfWork }): ReadActivityTools {
    return async ({ context, operationIds }) => {
        if (!operationIds.length) return new Map();
        const { ownerId, workspaceId } = context.scope;
        const { rows } = await unit.transaction({ work: ({ session }) => session.query({
            text: `SELECT operation_id, json_extract(payload, '$.call.name') AS tool
                FROM server_tool_operations WHERE owner_id=$1 AND workspace_id=$2
                AND operation_id IN (SELECT value FROM json_each($3)) LIMIT 50`,
            values: [ownerId, workspaceId, JSON.stringify(operationIds.slice(0, 50))],
        }) });
        return new Map(rows.flatMap(row => {
            const operation = idSchema.safeParse(row.operation_id);
            const tool = idSchema.safeParse(row.tool);
            return operation.success && tool.success ? [[operation.data, tool.data] as const] : [];
        }));
    };
}
