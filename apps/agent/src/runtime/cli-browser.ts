import type { NativeAgentRuntime } from '@jini-ai/agent-runtime';
import type { CliLaunch, ToolDescriptor } from '@open-marketing/contracts';

/** The same Jini definition and help probe also gate the actual CLI flag. */
export function supportsNativeBrowserExtension({ native, runtimeId }: { native: NativeAgentRuntime; runtimeId: string }): boolean {
 return native.getAgentDef({ id: runtimeId })?.supportsChromeIntegration === true && native.state.capabilities.get(runtimeId)?.chrome === true;
}

const chromeServer = 'mcp__claude-in-chrome';
const chromeReads = ['tabs_context_mcp', 'read_page', 'get_page_text', 'find'].map(name => chromeServer + '__' + name);

/** Claude registers its built-in Chrome server alongside the strict dynamic MCP config.
 * Only allow observational operations in restricted mode. Full native access cannot enforce this list.
 */
export function nativeBrowserOptions({ launch, native, tools }: { launch: CliLaunch; native: NativeAgentRuntime; tools: readonly ToolDescriptor[] }) {
 const chromeIntegration = !launch.nativeToolAccess && launch.nativeBrowserExtension === true && supportsNativeBrowserExtension({ native, runtimeId: launch.runtimeId });
 if (launch.nativeToolAccess) return { chromeIntegration, allowedTools: undefined, disallowedTools: undefined, settings: undefined };
 const allowedTools = launch.allowedTools?.filter(tool => !tool.endsWith('__*') && !tool.startsWith(chromeServer));
 if (!chromeIntegration) return { chromeIntegration, allowedTools, disallowedTools: launch.disallowedTools,
  settings: launch.settings && JSON.stringify(launch.settings) };
 const permissions = launch.settings?.permissions;
 const hostPermissions = permissions && typeof permissions === 'object' && !Array.isArray(permissions) ? permissions : {};
 return { chromeIntegration, allowedTools: [...(allowedTools ?? tools.map(tool => 'mcp__jini__' + tool.name)), ...chromeReads], disallowedTools: launch.disallowedTools,
  settings: JSON.stringify({ ...launch.settings, permissions: { ...hostPermissions, defaultMode: 'dontAsk' } }) };
}

const chromeGuidance = [
 'Claude in Chrome can only read and find information in tabs the owner has open. Report what you actually read there. It cannot act on a page or take control from the owner.',
 'Use the matching Open Marketing tool or the Open Marketing browser for page actions. Use its exact review for submissions, posts, sends, spend and deletion, and ask the owner to sign in or enter private information. Wait for Hand back and verify the result before continuing.',
].join(' ');

export function nativeBrowserGuidance({ launch, enabled }: { launch: CliLaunch; enabled: boolean }): string {
 if (enabled) return chromeGuidance;
 return launch.browserFallbackGuidance ?? '';
}
