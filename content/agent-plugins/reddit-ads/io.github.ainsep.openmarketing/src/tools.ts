import { accountDiscoveryTool, definePluginTools } from "@open-marketing/contracts";
import type { PluginCapabilityDependencies, PluginConfiguration, PluginConnectionConfiguration, PluginToolsFactory } from "@open-marketing/contracts";
import { discoverAccounts } from "./account-discovery.js";

export const { tools, parseTool } = definePluginTools({ tools: [accountDiscoveryTool({ platform: "Reddit Ads" }, { argumentsText: "accountId: the ad account ID shown in Reddit Ads Manager." })] });

/** Agent tools of this plugin; construction is inert.
 * @example createTools(dependencies).invoke(call)
 */
export function createTools(required: PluginCapabilityDependencies<PluginConfiguration | PluginConnectionConfiguration>): ReturnType<PluginToolsFactory> {
  return { async invoke(call, optional) {
    if (call.name !== "accounts_discover") return { ok: false, error: { code: "invalid_input", message: "Unknown Reddit tool", retryable: false } };
    return discoverAccounts({ dependencies: required, call }, optional).catch(() => ({ ok: false as const, error: { code: "unavailable" as const, message: "Reddit account read failed", retryable: false } }));
  } };
}
