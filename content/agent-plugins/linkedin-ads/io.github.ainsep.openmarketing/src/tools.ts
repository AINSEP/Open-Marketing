import { callContextSchema, pluginConfigurationSchema } from "@open-marketing/contracts";
import type { PluginCapabilityDependencies, PluginConfiguration, PluginConnectionConfiguration, PluginToolsFactory } from "@open-marketing/contracts";
import { discoverAccounts } from "./account-discovery.js";
import { parseTool, vendorIdSchema } from "./commands.js";
import type { LinkedInCommand } from "./commands.js";
import { createLinkedInAdsAdapter, failure, linkedInApiVersion, readAccountCurrency, sameScope } from "./transport.js";

/** Inert fixed tool ABI; the host owns approval and guarded fetch. Each call resolves currency
 * and credentials afresh. O(b<=1MiB), one metadata GET plus one bounded vendor call, no retries.
 * @example createTools({ configuration, credentials, fetch, clock, observer, wait }).invoke(call) */
export function createTools(required: PluginCapabilityDependencies<PluginConfiguration | PluginConnectionConfiguration>): ReturnType<PluginToolsFactory> {
  return { async invoke(call, optional) {
    try {
      if (call.name === "accounts_discover") return await discoverAccounts({ dependencies: required, call }, optional);
      const command = parseTool({ name: call.name, input: call.input });
      if (!command.ok) return command;
      const configuration = pluginConfigurationSchema.extend({ accountId: vendorIdSchema }).safeParse(required.configuration);
      const context = callContextSchema.safeParse(call.context);
      if (!configuration.success || !context.success) return failure({ code: "invalid_input" });
      const binding = configuration.data;
      if (call.connection.accountId !== binding.accountId || call.connection.connectionId !== binding.connectionId || !sameScope({ first: context.data.scope, second: binding.scope })) return failure({ code: "forbidden" });
      const currency = await readAccountCurrency({ ...required, connectionId: binding.connectionId, accountId: binding.accountId }, optional);
      if (!currency.ok) return currency;
      return createLinkedInAdsAdapter({ ...required, configuration: { scope: binding.scope, connectionId: binding.connectionId, accountId: binding.accountId, pluginDigest: binding.pluginDigest, currency: currency.value, apiVersion: linkedInApiVersion, bindingId: "linkedin-ads.stop.v1" }, gateway: { dispatch: call => call.execute() } }).invoke({ context: context.data, operationId: call.operationId, command: command.value as LinkedInCommand, moneyExposure: call.moneyExposure, requiredLimit: call.requiredLimit }, optional);
    } catch { return failure({ code: optional?.signal?.aborted ? "cancelled" : "unavailable" }); }
  } };
}
