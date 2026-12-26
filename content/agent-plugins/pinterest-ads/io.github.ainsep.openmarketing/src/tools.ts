import { accountDiscoveryTool, definePluginTools } from "@open-marketing/contracts";
import type { PluginCapabilityDependencies, PluginConfiguration, PluginConnectionConfiguration, PluginToolsFactory } from "@open-marketing/contracts";
import { discoverAccounts } from "./account-discovery.js";
import { failure } from "./ports.js";

export const { tools, parseTool } = definePluginTools({ tools: [accountDiscoveryTool({ platform: "Pinterest Ads" })] });

/** Agent tools of this plugin; construction is inert.
 * @example createTools(dependencies).invoke(call)
 */
export function createTools(required: PluginCapabilityDependencies<PluginConfiguration | PluginConnectionConfiguration>): ReturnType<PluginToolsFactory> {
  return { async invoke(call, optional) {
    if (call.name !== "accounts_discover") return failure({ code: "invalid_input" });
    return discoverAccounts({ dependencies: required, call }, optional).catch(() => failure({ code: optional?.signal?.aborted ? "cancelled" : "unavailable" }));
  } };
}
