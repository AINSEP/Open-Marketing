import type { NativeAgentRuntime } from '@jini-ai/agent-runtime';
import type { CliLaunch } from '@open-marketing/contracts';

/** The same Jini definition and help probe also gate the actual CLI flag. */
export function supportsNativeBrowserExtension({ native, runtimeId }: { native: NativeAgentRuntime; runtimeId: string }): boolean {
 return native.getAgentDef({ id: runtimeId })?.supportsChromeIntegration === true && native.state.capabilities.get(runtimeId)?.chrome === true;
}

const chromeServer = 'mcp__claude-in-chrome';
/** Server rule plus wildcard: every Claude in Chrome tool, current and future, across CLI versions. */
const chromeTools = [chromeServer, chromeServer + '__*'];
const bridgeTools = ['mcp__jini__search_tools', 'mcp__jini__describe_tool', 'mcp__jini__execute_tool'];

/** Claude registers its built-in Chrome server alongside the strict dynamic MCP config.
 * All Chrome tools are allowed; the prompt and OM's approval card guard posting, sending and spending.
 */
export function nativeBrowserOptions({ launch, native }: { launch: CliLaunch; native: NativeAgentRuntime }) {
 const chromeIntegration = launch.nativeBrowserExtension === true && supportsNativeBrowserExtension({ native, runtimeId: launch.runtimeId });
 if (launch.nativeToolAccess) return { chromeIntegration,
  allowedTools: chromeIntegration ? chromeTools : undefined, disallowedTools: undefined, settings: undefined };
 const allowedTools = launch.allowedTools?.filter(tool => !tool.endsWith('__*'));
 if (!chromeIntegration) return { chromeIntegration, allowedTools, disallowedTools: launch.disallowedTools,
  settings: launch.settings && JSON.stringify(launch.settings) };
 const permissions = launch.settings?.permissions;
 const hostPermissions = permissions && typeof permissions === 'object' && !Array.isArray(permissions) ? permissions : {};
 return { chromeIntegration, allowedTools: [...(allowedTools ?? bridgeTools), ...chromeTools], disallowedTools: launch.disallowedTools,
  settings: JSON.stringify({ ...launch.settings, permissions: { ...hostPermissions, defaultMode: 'dontAsk' } }) };
}

const chromeGuidance = [
 'Claude in Chrome is on for this run: it is the owner’s own Chrome, already signed in to their sites. Use it for everything in a browser: reading, searching, clicking, typing, filling forms, uploading and drafting.',
 'Before the final click to post, send, publish or spend, use search_tools to find om_post_guard. Read the signed-in account and pass the site origin, account, exact destination, text and media names for OM’s approval card. Wait for approval. Read the account and draft again and call om_post_guard with recheck: true and a fresh operation ID just before clicking. Click only if the recheck returns approved. If the owner declines or the guard stops you, tell the owner what happened.',
 'Only if Claude in Chrome tools are missing or report that the browser is disconnected or inaccessible, continue with om_browser_*.',
].join(' ');

export function nativeBrowserGuidance({ launch, enabled }: { launch: CliLaunch; enabled: boolean }): string {
 if (enabled) return chromeGuidance;
 return launch.browserFallbackGuidance ?? '';
}
