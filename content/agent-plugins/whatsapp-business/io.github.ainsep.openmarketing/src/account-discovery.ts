import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { CallContext, CallOptions, Outcome, PluginCapabilityDependencies, PluginConfiguration, PluginConnectionConfiguration } from "@open-marketing/contracts";
import { vendorIdSchema } from "./commands.js";
import type { WhatsAppDependencies } from "./ports.js";
import { createWhatsAppBusinessAdapter, failure, parseCredential } from "./transport.js";

export const accountDiscoveryInput = z.strictObject({ accountId: vendorIdSchema.optional() });
export type AccountDiscoveryInput = z.infer<typeof accountDiscoveryInput>;
export const accountDiscoveryTool = {
  name: "accounts_discover", description: "Confirm the saved WhatsApp Business Account and its configured phone number.",
  inputSchema: accountDiscoveryInput, effects: ["read" as const], capabilityId: "accounts.discover.v1", connectionOnly: true as const,
};

/** Require both a matching WABA and phone membership on its bounded sender page. */
export async function discoverAccounts(required: { dependencies: PluginCapabilityDependencies<PluginConfiguration | PluginConnectionConfiguration> & Pick<WhatsAppDependencies, "createDeadline">;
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
    const { wabaId: accountId, phoneNumberId } = credential.value;
    if (!accountId || !phoneNumberId || (binding.accountId ?? accountId) !== accountId || (input.accountId ?? accountId) !== accountId) return failure({ code: "forbidden" });
    const adapter = createWhatsAppBusinessAdapter({ ...dependencies, configuration: { ...binding, accountId }, credentials: { access: async () => envelope } });
    const account = await adapter.invoke({ context, operationId, command: { kind: "get_account_status" } }, optional);
    if (!account.ok) return account;
    const senders = await adapter.invoke({ context, operationId, command: { kind: "list_senders" } }, optional);
    if (!senders.ok) return senders;
    if (!("id" in account.value.data && "items" in senders.value.data && senders.value.data.items.some(sender => sender.id === phoneNumberId))) return failure({ code: "forbidden" });
    return { ok: true, value: { accounts: [{ accountId: account.value.data.id }], hasMore: false } };
  } catch { return failure({ code: "unavailable" }); }
}
