import type { WorkspaceRepository } from "../store.js";
import { createRepository } from "../repository.js";
import { z } from "zod";
import { idSchema } from "@open-marketing/contracts";
import type { ObserverPort, Scope } from "@open-marketing/contracts";
import type { AccountBinding } from "../types.js";
import type { WorkspaceStore } from "../store.js";
import { accountLookup, failure, sameBinding } from "../rules.js";
import type { WorkspaceSqlDatabase, WorkspaceSqlSession } from "../sql.js";

const bindingColumns = "id, owner_id, workspace_id, connection_id, external_account_id, plugin_id, login_account_id";
const bindingRowSchema = z.strictObject({ id: idSchema, owner_id: idSchema, workspace_id: idSchema, connection_id: idSchema, external_account_id: idSchema, plugin_id: idSchema.nullable(), login_account_id: idSchema.nullable() });
const existsRowSchema = z.strictObject({ found: z.literal(1) });

/** Decode bounded SQL output; bad driver/row shapes throw into the typed repository boundary.
 * @complexity O(p) time/space for p <= max rows (at most 101 for listing).
 */
function readBindings(required: { rows: readonly unknown[]; max: number }): AccountBinding[] {
  const rows = z.array(bindingRowSchema).max(required.max).parse(required.rows);
  return rows.map(row => ({ id: row.id, scope: { ownerId: row.owner_id, workspaceId: row.workspace_id }, connectionId: row.connection_id, externalAccountId: row.external_account_id,
    ...(row.plugin_id === null ? {} : { pluginId: row.plugin_id }), ...(row.login_account_id === null ? {} : { loginAccountId: row.login_account_id }) }));
}

/** Parameterized account lookup, always qualified by full scope. @complexity O(log n) with indexes. */
async function findBinding(required: { db: WorkspaceSqlSession } & Parameters<WorkspaceStore["find"]>[0]) {
  const { db, scope, externalAccountId, pluginId } = required;
  const values = [scope.ownerId, scope.workspaceId, externalAccountId];
  if (pluginId !== undefined) values.push(pluginId);
  const result = await db.query({ text: `SELECT ${bindingColumns} FROM workspace_account_binding WHERE owner_id = $1 AND workspace_id = $2 AND external_account_id = $3${pluginId === undefined ? "" : " AND plugin_id = $4"} LIMIT 2`, values });
  const [first, second] = readBindings({ rows: result.rows, max: 2 });
  return accountLookup({ first, second });
}

/** Records that a connection belongs to this workspace, once the caller has proved it can use it. @complexity O(log n). */
export async function rememberWorkspaceConnection(required: { db: Pick<WorkspaceSqlSession, "query">; scope: Scope; connectionId: string }): Promise<void> {
  await required.db.query({ text: "INSERT INTO workspace_connection_scope (owner_id, workspace_id, connection_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", values: [required.scope.ownerId, required.scope.workspaceId, required.connectionId] });
}

/** Ownership checks and insertion happen in one serialized write transaction. Constraints arbitrate
 * concurrent writers; ON CONFLICT does not overwrite an existing binding;
 * a replay of the same binding only updates its manager account. @complexity O(log n), fixed query count.
 */
async function bindTransaction(required: { db: WorkspaceSqlSession } & Parameters<WorkspaceStore["bind"]>[0]) {
  const { binding, db } = required;
  const ownership = await db.query({ text: "SELECT 1 AS found FROM workspace_connection_scope WHERE owner_id = $1 AND workspace_id = $2 AND connection_id = $3 LIMIT 1", values: [binding.scope.ownerId, binding.scope.workspaceId, binding.connectionId] });
  if (z.array(existsRowSchema).max(1).parse(ownership.rows).length === 0) return failure<AccountBinding>({ code: "forbidden", message: "Connection is not owned by this workspace" });
  await db.query({ text: `INSERT INTO workspace_account_binding (${bindingColumns}) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`, values: [binding.id, binding.scope.ownerId, binding.scope.workspaceId, binding.connectionId, binding.externalAccountId, binding.pluginId, binding.loginAccountId ?? null] });
  // Only the exact same binding takes a new manager; a competing one is left alone and reported below.
  await db.query({ text: "UPDATE workspace_account_binding SET login_account_id = $1 WHERE owner_id = $2 AND workspace_id = $3 AND id = $4 AND connection_id = $5 AND external_account_id = $6 AND plugin_id = $7", values: [binding.loginAccountId ?? null, binding.scope.ownerId, binding.scope.workspaceId, binding.id, binding.connectionId, binding.externalAccountId, binding.pluginId] });
  const found = await findBinding({ db, ...binding });
  if (!found.ok) return found;
  if (!found.value || !sameBinding({ left: found.value, right: binding })) return failure<AccountBinding>({ code: "conflict", message: "Account binding conflicts with an existing binding" });
  return { ok: true as const, value: found.value };
}

/** Persistent adapter for both repository and scoped lookup. Factory is inert; migrations are
 * never applied here. @example createSqlWorkspaceRepo({ db: serverDbAdapter })
 * @complexity O(1) construction, fixed indexed SQL queries per operation.
 */
export function createSqlWorkspaceRepo({ db }: { db: WorkspaceSqlDatabase }, optional?: { observer?: ObserverPort }): WorkspaceRepository {
  const store: WorkspaceStore = {
    async hasWorkspace({ scope }) {
      const result = await db.query({ text: "SELECT 1 AS found FROM workspace WHERE owner_id = $1 AND workspace_id = $2 LIMIT 1", values: [scope.ownerId, scope.workspaceId] });
      return z.array(existsRowSchema).max(1).parse(result.rows).length === 1;
    },
    async bind({ binding }) {
      return db.transaction({ work: ({ session }) => bindTransaction({ db: session, binding }) });
    },
    async find(input) { return findBinding({ db, ...input }); },
    /** Scope-qualified primary-key seek; decode at most limit rows. @complexity O(log n + p), p <=101. */
    async list({ scope, after, limit }) {
      const result = await db.query({ text: `SELECT ${bindingColumns} FROM workspace_account_binding WHERE owner_id = $1 AND workspace_id = $2 AND ($3 IS NULL OR id > $3) ORDER BY id LIMIT $4`, values: [scope.ownerId, scope.workspaceId, after ?? null, limit] });
      return readBindings({ rows: result.rows, max: limit });
    },
  };
  return createRepository({ store }, optional);
}
