import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { CallContext, CallOptions, Outcome, PluginCapabilityDependencies, PluginConfiguration, PluginConnectionConfiguration } from "@open-marketing/contracts";
import { configurationSchema } from "./commands.js";
import type { TwilioDependencies } from "./ports.js";
import { createTwilioSmsAdapter, failure, parseCredential } from "./transport.js";

export const accountDiscoveryInput = z.strictObject({ accountId: configurationSchema.shape.accountId.optional().describe("Optional Twilio Account SID to check against the saved API key.") });
export type AccountDiscoveryInput = z.infer<typeof accountDiscoveryInput>;
export const accountDiscoveryTool = {
  name: "accounts_discover", description: `Confirm which Twilio account a saved API key can access.
Use when: You are connecting Twilio or need to verify the account linked to its key.
Don't use when: You need the messaging service or sender registration — use vendor_twilio_sms_om_twilio_sender_status instead.
Arguments: Omit accountId to use the Account SID in the saved credential.
Returns: An accounts list with the verified accountId and hasMore set to false.
Side effects: None; read-only.
Fails when: The account or workspace binding differs (forbidden), the credential cannot be authenticated (unauthenticated), or Twilio cannot be reached (unavailable).`,
  inputSchema: accountDiscoveryInput, effects: ["read" as const], capabilityId: "accounts.discover.v1", connectionOnly: true as const,
};

/** Read the saved account with the existing bounded account-status transport. */
export async function discoverAccounts(required: { dependencies: PluginCapabilityDependencies<PluginConfiguration | PluginConnectionConfiguration> & Pick<TwilioDependencies, "deadlineSignal">;
  context: CallContext; operationId: string; input: AccountDiscoveryInput }, optional?: CallOptions): Promise<Outcome<{ accounts: { accountId: string }[]; hasMore: false }>> {
  const { dependencies, context, operationId, input } = required;
  const { configuration: binding } = dependencies;
  if (!isDeepStrictEqual(context.scope, binding.scope)) return failure({ code: "forbidden" });
  if (optional?.signal?.aborted) return failure({ code: "cancelled" });
  try {
    const envelope = await dependencies.credentials.access({ connectionId: binding.connectionId, accountId: binding.accountId }, optional);
    if (!envelope.ok) return failure({ code: envelope.error.code });
    const credential = parseCredential({ envelope: envelope.value });
    if (!credential.ok) return credential;
    const accountId = credential.value.accountSid;
    if ((binding.accountId ?? accountId) !== accountId || (input.accountId ?? accountId) !== accountId) return failure({ code: "forbidden" });
    const adapter = createTwilioSmsAdapter({ ...dependencies, configuration: { ...binding, accountId }, credentials: { access: async () => envelope } });
    const result = await adapter.invoke({ context, operationId, command: { kind: "account_status" } }, optional);
    if (!result.ok) return result;
    if (!result.value.data) return failure({ code: "forbidden" });
    return { ok: true, value: { accounts: [{ accountId: result.value.data.sid }], hasMore: false } };
  } catch { return failure({ code: "unavailable" }); }
}
