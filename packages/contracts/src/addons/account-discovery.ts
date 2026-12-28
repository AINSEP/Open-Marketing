import { z } from "zod";
import { pluginConfigurationSchema, pluginConnectionConfigurationSchema } from "../capabilities/index.js";
import type { PluginConfiguration, PluginConnectionConfiguration } from "../capabilities/index.js";
import { idSchema, parseBoundary } from "../values/index.js";
import type { Outcome } from "../values/index.js";
import type { PluginToolInvocation } from "./index.js";

/** Arguments of every plugin's accounts_discover tool. */
export const accountDiscoveryInputSchema = z.strictObject({
  accountId: idSchema.optional().describe("Return only this account. Omit to list the accounts this sign-in can use."),
});
export type AccountDiscoveryInput = z.infer<typeof accountDiscoveryInputSchema>;
export type AccountDiscovery = { accounts: { accountId: string; label: string; loginAccountId?: string }[]; hasMore: boolean; clarification?: string };
/** One provider row before shaping; a provider that leaves the name out is shown by its ID.
 * loginAccountId is the manager account to sign in through, for an account the sign-in cannot open directly. */
export type ListedRow = { id: string; name?: string; loginAccountId?: string };

/** The connection-only discovery tool every account-scoped plugin declares; only the platform name differs.
 * A provider that cannot list accounts from its sign-in says how to give one in `argumentsText`.
 * @example definePluginTools({ tools: [accountDiscoveryTool({ platform: "Example Ads" })] })
 */
export function accountDiscoveryTool(required: { platform: string }, optional: { argumentsText?: string } = {}) {
  const { platform } = required;
  const { argumentsText = "Optionally give one accountId to return only that account." } = optional;
  return {
    name: "accounts_discover",
    description: `List the ${platform} accounts the saved sign-in can use.
Use when: ${platform} is connected and no account is linked to this workspace yet.
Don't use when: The account is already linked — use om_account_binding_get instead.
Arguments: ${argumentsText}
Returns: accounts with accountId and label, and hasMore. Link the chosen one with om_account_bind.
Side effects: None; read-only.
Fails when: The connection is missing or rejected, or ${platform} cannot be reached.`,
    inputSchema: accountDiscoveryInputSchema.describe(argumentsText),
    effects: ["read" as const],
    capabilityId: "accounts.discover.v1",
    connectionOnly: true as const,
  };
}

/** Discovery runs before any account is linked, so the account may be null; scope and connection must still match. O(1). */
export function discoveryConfiguration(required: { configuration: unknown; call: PluginToolInvocation }): Outcome<PluginConfiguration | PluginConnectionConfiguration> {
  const parsed = parseBoundary<PluginConfiguration | PluginConnectionConfiguration>({
    schema: pluginConfigurationSchema.or(pluginConnectionConfigurationSchema), input: required.configuration });
  if (!parsed.ok) return parsed;
  const { context, connection } = required.call;
  const { scope, connectionId, accountId } = parsed.value;
  const matches = context.scope.ownerId === scope.ownerId && context.scope.workspaceId === scope.workspaceId
    && connection.connectionId === connectionId && connection.accountId === accountId;
  if (!matches) return { ok: false, error: { code: "forbidden", message: "Account discovery connection mismatch", retryable: false } };
  return parsed;
}

const clarification = "If more than one account matches the request, ask which one to use and wait for the answer before reading reports or making changes. Appearance and other settings asked for in the same message count as changes, so leave them unchanged until that answer.";

/** At most 100 accounts; a longer or unfinished provider list is only reported. O(rows). */
export function accountDiscoveryResult(required: { rows: readonly ListedRow[]; hasMore: boolean }, optional: AccountDiscoveryInput = {}): AccountDiscovery {
  const rows = optional.accountId === undefined ? required.rows : required.rows.filter(row => row.id === optional.accountId);
  const accounts = rows.slice(0, 100).map(row => ({ accountId: row.id, label: rowLabel(row),
    ...(row.loginAccountId === undefined ? {} : { loginAccountId: row.loginAccountId }) }));
  return { accounts, hasMore: required.hasMore || rows.length > 100, ...(accounts.length > 1 ? { clarification } : {}) };
}

/** The ad.choices.list.v1 output from one provider page. O(rows). */
export function adChoicesResult(required: { rows: readonly ListedRow[]; hasMore: boolean }): { items: { id: string; label: string }[]; hasMore: boolean } {
  return { items: required.rows.slice(0, 100).map(row => ({ id: row.id, label: rowLabel(row) })), hasMore: required.hasMore || required.rows.length > 100 };
}

function rowLabel(row: ListedRow): string {
  return (row.name?.trim() || row.id).slice(0, 500).replace(/[\uD800-\uDBFF]$/u, "");
}
