/** A CLI can use plugins installed in its own home, which Open Marketing never delivered. Its tool
 * calls are the only record of that, so the chat's "Using:" pill is filled from them. */
import { agentPluginUsageItemSchema, type AgentPluginUsageItem } from '@open-marketing/contracts';
import type { CliTurnRunner } from './model.js';

/** Claude Code names an MCP call `mcp__<server>__<tool>`; Jini's Codex stream does the same. */
const mcpCall = /^mcp__(.+?)__(.+)$/u;
/** A server that came inside a CLI plugin is named `plugin_<plugin>_<server>`. */
const insidePlugin = /^plugin_([^_]+)_/u;
/** Jini's bridge entry, and the name its Codex stream gives a call that carries no server. */
const notPlugins = new Set(['jini', 'external']);
/** The name `createCliStdioRegistration` gives Open Marketing's bridge in a CLI's own config. */
const ownRegistration = /^om-[a-f0-9]{24}$/u;

/** The bridge may be registered under another name, so its own tools are told apart by tool name too.
 * @complexity O(t) over the bridged tools.
 */
function ownPlugin({ name, bridgeTools }: { name: unknown; bridgeTools: readonly { name: string }[] }): AgentPluginUsageItem | undefined {
 const call = typeof name === 'string' ? mcpCall.exec(name) : null;
 if (!call || notPlugins.has(call[1]) || ownRegistration.test(call[1]) || bridgeTools.some(tool => tool.name === call[2])) return;
 const id = insidePlugin.exec(call[1])?.[1] ?? call[1];
 const item = agentPluginUsageItemSchema.safeParse({ id, name: id });
 return item.success ? item.data : undefined;
}

/** @example reportOwnPlugin({ input, event: { type: 'tool_use', name: 'mcp__notes__read' } }); */
export function reportOwnPlugin({ input, event }: {
 input: Pick<Parameters<CliTurnRunner['run']>[0], 'tools' | 'onPluginUsed'>; event: { type: string; name?: unknown };
}): void {
 if (event.type !== 'tool_use') return;
 const plugin = ownPlugin({ name: event.name, bridgeTools: input.tools });
 if (plugin) input.onPluginUsed?.({ plugin });
}
