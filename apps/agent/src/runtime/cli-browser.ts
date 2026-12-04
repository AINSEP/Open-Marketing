import type { NativeAgentRuntime } from '@jini-ai/agent-runtime';
import type { CliLaunch } from '@open-marketing/contracts';

/** The same Jini definition and help probe also gate the actual CLI flag. */
export function supportsNativeBrowserExtension({ native, runtimeId }: { native: NativeAgentRuntime; runtimeId: string }): boolean {
 return native.getAgentDef({ id: runtimeId })?.supportsChromeIntegration === true && native.state.capabilities.get(runtimeId)?.chrome === true;
}

const chromeToolPrefix = 'mcp__claude-in-chrome__';
const chromePermission = chromeToolPrefix + '*';
const chromeReadTools = ['tabs_context_mcp', 'tabs_create_mcp', 'navigate', 'read_page', 'find', 'get_page_text'];
const chromeBlockedTools = [
 'browser_batch', 'computer', 'file_upload', 'form_input', 'gif_creator', 'javascript_tool', 'list_connected_browsers',
 'read_console_messages', 'read_network_requests', 'request_user_tab', 'resize_window', 'select_browser',
 'shortcuts_execute', 'shortcuts_list', 'switch_browser', 'tabs_close_mcp', 'upload_image',
].map(tool => chromeToolPrefix + tool);
const chromeReadOnlyHook = {
 matcher: '^' + chromeToolPrefix + '(?!(?:' + chromeReadTools.join('|') + ')$)',
 hooks: [{ type: 'command', command: 'exit 2', onFailure: 'block' }],
};

/** Claude registers its built-in Chrome server alongside the strict dynamic MCP config.
 * Block current interaction tools in argv and new tools at PreToolUse. OM's commit tool owns writes.
 */
export function nativeBrowserOptions({ launch, native }: { launch: CliLaunch; native: NativeAgentRuntime }) {
 const chromeIntegration = launch.nativeBrowserExtension === true && launch.allowedTools?.includes(chromePermission) === true
  && supportsNativeBrowserExtension({ native, runtimeId: launch.runtimeId });
 const allowedTools = launch.allowedTools?.filter(tool => !tool.endsWith('__*'));
 if (!chromeIntegration) return { chromeIntegration, allowedTools, disallowedTools: launch.disallowedTools,
  settings: launch.settings && JSON.stringify(launch.settings) };
 const permissions = launch.settings?.permissions;
 const hostPermissions = permissions && typeof permissions === 'object' && !Array.isArray(permissions) ? permissions : {};
 // Expand the plugin's server wildcard to reviewed read tools, without granting interactive approvals.
 return { chromeIntegration, allowedTools: [...(allowedTools ?? []), ...chromeReadTools.map(tool => chromeToolPrefix + tool)],
  disallowedTools: [...(launch.disallowedTools ?? []), ...chromeBlockedTools],
  settings: JSON.stringify({ ...launch.settings, permissions: { ...hostPermissions, defaultMode: 'dontAsk' }, hooks: { PreToolUse: [chromeReadOnlyHook] } }) };
}

export function nativeBrowserGuidance({ launch, enabled }: { launch: CliLaunch; enabled: boolean }): string {
 if (enabled) return 'Claude in Chrome is enabled for this run. Use it for reading the owner’s signed-in sites when connected. If its tools are missing or report that the browser is disconnected or inaccessible, continue with om_browser_*. Use OM’s exact approval flow via om_browser_commit for posts, publishing, sending, purchases, spending, deletion, and account or key creation. Use om_browser_handoff for payments.';
 return launch.browserFallbackGuidance ?? '';
}
