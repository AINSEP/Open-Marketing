/** Write-through snapshots, not a queue: only the dispatcher may invoke an operation. */
import type { CallContext, ClockPort, Outcome, Scope, SqlSession, UnitOfWork } from '@open-marketing/contracts';
import { idSchema, scopeSchema } from '@open-marketing/contracts';
import { storedToolOperationSchema } from './om-tool-types.js';
import type { StoredToolOperation } from './om-tool-types.js';
import { localFailure } from './composition/local-auth.js';

/** Awaited write-through persistence; adapters never invoke or replay operations. */
export interface ToolOperationStore {
    save(required: { context: CallContext; operation: StoredToolOperation }): Promise<Outcome<void>>;
    /** Compact a terminal body, retaining scope, digest and exact outcome for replay. */
    archive(required: { context: CallContext; operation: StoredToolOperation }): Promise<Outcome<void>>;
    /** Read one settled identity, including a result committed by another worker before archival; it cannot supply dispatch or approval authority. */
    replay(required: { context: CallContext; operationId: string }): Promise<Outcome<StoredToolOperation | null>>;
    /** Includes at most 256 full bodies, oldest first; archives are read individually. */
    loadOpen(required: { scope: Scope }): Promise<Outcome<readonly StoredToolOperation[]>>;
}
/** Remove reviewed arguments/cards only after an operation is terminal. Results remain exact.
 * The retained digest covers the original entire call, including its idempotency key.
 */
export function compactToolOperation(required: { operation: StoredToolOperation }): StoredToolOperation {
    const operation = required.operation;
    if (operation.state.status === 'pending' || operation.executing) throw new Error('Cannot archive an active operation');
    return { ...operation, call: { ...operation.call, input: {} }, card: undefined, approvalId: undefined, grantChoice: undefined,
        request: { ...operation.request, arguments: {}, generation: undefined } };
}
/** Parse both adapters' snapshots; invalid storage cannot restore dispatch authority. @complexity O(b), b <=256KiB. */
export function decodeToolOperation(required: { payload: unknown; scope: Scope; operationId?: string }): StoredToolOperation {
    if (typeof required.payload !== 'string' || Buffer.byteLength(required.payload) > 262144) throw new Error('Operation payload exceeds bound');
    const operation = storedToolOperationSchema.parse(JSON.parse(required.payload));
    if (operation.context.scope.ownerId !== required.scope.ownerId || operation.context.scope.workspaceId !== required.scope.workspaceId
        || operation.call.operationId !== operation.state.operationId) throw new Error('Operation scope/identity mismatch');
    if (required.operationId && operation.call.operationId !== required.operationId) throw new Error('Operation key mismatch');
    return operation;
}
/** Other workers have no local copy. Return the same receipt before and after compaction. */
function receipt(input: { payload: unknown; context: CallContext; operationId: string }): StoredToolOperation | null {
    if (input.payload === undefined) return null;
    const operation = decodeToolOperation({ ...input, scope: input.context.scope });
    if (operation.executing || operation.state.status === 'pending') return null;
    return compactToolOperation({ operation });
}
/** Storage errors never imply retry authority. @complexity O(1). */
function unavailable<T>(): Outcome<T> {
    return { ok: false, error: { code: 'unavailable', message: 'Tool operation storage unavailable; reconcile before retrying', retryable: false } };
}
/** Preserve insertion order on updates, including compaction. One indexed scope sequence read
 * and one upsert in the caller's transaction; no transaction spans tool invocation.
 */
async function writeSnapshot(required: { session: SqlSession; context: CallContext; operation: StoredToolOperation; status: string; now?: number }): Promise<void> {
    const { operation } = required;
    const settledAt = operation.state.status === 'pending' || operation.executing ? null : required.now ?? null;
    await required.session.query({ text: `INSERT INTO server_tool_operations
        (owner_id,workspace_id,operation_id,status,card_id,payload,retention_order,settled_at)
        VALUES ($1,$2,$3,$4,$5,$6,(SELECT COALESCE(MAX(retention_order),0)+1 FROM server_tool_operations WHERE owner_id=$1 AND workspace_id=$2),$7)
        ON CONFLICT (owner_id,workspace_id,operation_id) DO UPDATE SET status=excluded.status,card_id=excluded.card_id,payload=excluded.payload,
        settled_at=CASE WHEN excluded.status IN ('pending','dispatching') THEN NULL ELSE COALESCE(server_tool_operations.settled_at,excluded.settled_at) END`,
        values: [required.context.scope.ownerId, required.context.scope.workspaceId, operation.call.operationId, required.status,
            operation.card?.cardId ?? null, JSON.stringify(operation), settledAt] });
}
/** Portable SQL upserts on the one server transaction owner. Retains <=256 full bodies per scope.
 * @example const store = createSqlToolOperationStore({ unit });
 * @complexity O(b) per save and O(n*b) per bounded load, n <=256, b <=256KiB.
 */
export function createSqlToolOperationStore(required: { unit: UnitOfWork; clock?: ClockPort }): ToolOperationStore {
    return {
        async save(input): Promise<Outcome<void>> {
            try {
                const operation = decodeToolOperation({ payload: JSON.stringify(input.operation), scope: input.context.scope });
                return await required.unit.transaction<Outcome<void>>({ work: async ({ session }) => {
                    const values = [input.context.scope.ownerId, input.context.scope.workspaceId, operation.call.operationId];
                    const count = await session.query({ text: "SELECT COUNT(*) AS total FROM server_tool_operations WHERE owner_id=$1 AND workspace_id=$2 AND operation_id<>$3 AND status<>'replay'", values });
                    const total = Number(count.rows[0]?.total);
                    if (!Number.isSafeInteger(total) || total < 0) return unavailable();
                    if (total >= 256) return localFailure({ code: 'limit_exceeded', message: 'Tool operation storage capacity reached' });
                    const status = operation.executing && operation.state.status === 'pending' ? 'dispatching' : operation.state.status;
                    await writeSnapshot({ session, context: input.context, operation, status, now: required.clock?.now({}) });
                    return { ok: true, value: undefined };
                } });
            } catch { return unavailable(); }
        },
        async archive(input): Promise<Outcome<void>> {
            try {
                const { scope } = input.context;
                const given = decodeToolOperation({ payload: JSON.stringify(compactToolOperation(input)), scope });
                return await required.unit.transaction<Outcome<void>>({ work: async ({ session }) => {
                    // The stored ending wins: an erased person may have been removed from it since this copy was loaded.
                    const ended = await session.query({ text: "SELECT payload FROM server_tool_operations WHERE owner_id=$1 AND workspace_id=$2 AND operation_id=$3 AND status NOT IN ('pending','dispatching')",
                        values: [scope.ownerId, scope.workspaceId, input.operation.call.operationId] });
                    const operation = ended.rows[0]
                        ? compactToolOperation({ operation: decodeToolOperation({ payload: ended.rows[0].payload, scope }) }) : given;
                    await writeSnapshot({ session, context: input.context, operation, status: 'replay', now: required.clock?.now({}) });
                    return { ok: true, value: undefined };
                } });
            } catch { return unavailable(); }
        },
        async replay(input): Promise<Outcome<StoredToolOperation | null>> {
            try {
                scopeSchema.parse(input.context.scope); idSchema.parse(input.operationId);
                return await required.unit.transaction<Outcome<StoredToolOperation | null>>({ work: async ({ session }) => {
                    const result = await session.query({ text: "SELECT payload FROM om_retired_tool_operation WHERE owner_id=$1 AND workspace_id=$2 AND operation_id=$3 UNION ALL SELECT payload FROM server_tool_operations WHERE owner_id=$1 AND workspace_id=$2 AND operation_id=$3 AND status NOT IN ('pending','dispatching')",
                        values: [input.context.scope.ownerId, input.context.scope.workspaceId, input.operationId] });
                    return { ok: true, value: receipt({ ...input, payload: result.rows[0]?.payload }) };
                } });
            } catch { return unavailable(); }
        },
        async loadOpen(input): Promise<Outcome<readonly StoredToolOperation[]>> {
            try {
                scopeSchema.parse(input.scope);
                return await required.unit.transaction<Outcome<readonly StoredToolOperation[]>>({ work: async ({ session }) => {
                    const result = await session.query({ text: "SELECT payload FROM server_tool_operations WHERE owner_id=$1 AND workspace_id=$2 AND status<>'replay' ORDER BY retention_order LIMIT 257", values: [input.scope.ownerId, input.scope.workspaceId] });
                    if (result.rows.length > 256) return localFailure({ code: 'limit_exceeded', message: 'Tool operation restore capacity reached' });
                    return { ok: true, value: result.rows.map(row => decodeToolOperation({ payload: row.payload, scope: input.scope })) };
                } });
            } catch { return unavailable(); }
        },
    };
}
/** Storage double snapshots values on save/load, so reopening a dispatcher cannot mutate storage.
 * @example const store = createMemoryToolOperationStore({});
 * @complexity O(n*b), n <=256 records/scope, b <=256KiB.
 */
export function createMemoryToolOperationStore(_required: Record<string, never>): ToolOperationStore {
    const records = new Map<string, string>();
    const archives = new Map<string, string>();
    return {
        async save(input): Promise<Outcome<void>> {
            try {
                const operation = decodeToolOperation({ payload: JSON.stringify(input.operation), scope: input.context.scope });
                const prefix = JSON.stringify([input.context.scope.ownerId, input.context.scope.workspaceId]);
                const key = prefix + operation.call.operationId;
                if (!records.has(key) && [...records.keys()].filter(value => value.startsWith(prefix)).length >= 256)
                    return localFailure({ code: 'limit_exceeded', message: 'Tool operation storage capacity reached' });
                records.set(key, JSON.stringify(operation)); archives.delete(key);
                return { ok: true, value: undefined };
            } catch { return unavailable(); }
        },
        async archive(input): Promise<Outcome<void>> {
            try {
                const operation = decodeToolOperation({ payload: JSON.stringify(compactToolOperation(input)), scope: input.context.scope });
                const key = JSON.stringify([input.context.scope.ownerId, input.context.scope.workspaceId]) + operation.call.operationId;
                archives.set(key, JSON.stringify(operation)); records.delete(key);
                return { ok: true, value: undefined };
            } catch { return unavailable(); }
        },
        async replay(input): Promise<Outcome<StoredToolOperation | null>> {
            try {
                scopeSchema.parse(input.context.scope); idSchema.parse(input.operationId);
                const key = JSON.stringify([input.context.scope.ownerId, input.context.scope.workspaceId]) + input.operationId;
                return { ok: true, value: receipt({ ...input, payload: archives.get(key) ?? records.get(key) }) };
            } catch { return unavailable(); }
        },
        async loadOpen(input): Promise<Outcome<readonly StoredToolOperation[]>> {
            try {
                scopeSchema.parse(input.scope);
                const prefix = JSON.stringify([input.scope.ownerId, input.scope.workspaceId]);
                return { ok: true, value: [...records].filter(([key]) => key.startsWith(prefix)).map(([, payload]) => decodeToolOperation({ payload, scope: input.scope })) };
            } catch { return unavailable(); }
        },
    };
}
