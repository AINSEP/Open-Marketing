import type { NativeAgentRuntime } from '@jini-ai/agent-runtime';
import type { CliLaunch } from '@open-marketing/contracts';

/** The same Jini definition and help probe also gate the actual CLI flag. */
export function supportsNativeBrowserExtension({ native, runtimeId }: { native: NativeAgentRuntime; runtimeId: string }): boolean {
 return native.getAgentDef({ id: runtimeId })?.supportsChromeIntegration === true && native.state.capabilities.get(runtimeId)?.chrome === true;
}

const chromeServer = 'mcp__claude-in-chrome';
/** Server rule plus wildcard: every Claude in Chrome tool, current and future, across CLI versions. */
const chromeTools = [chromeServer, chromeServer + '__*'];

/** Claude registers its built-in Chrome server alongside the strict dynamic MCP config.
 * All Chrome tools are allowed; the prompt and OM's approval card guard posting, sending and spending.
 */
export function nativeBrowserOptions({ launch, native }: { launch: CliLaunch; native: NativeAgentRuntime }) {
 const chromeIntegration = launch.nativeBrowserExtension === true && supportsNativeBrowserExtension({ native, runtimeId: launch.runtimeId });
 const allowedTools = launch.allowedTools?.filter(tool => !tool.endsWith('__*'));
 if (!chromeIntegration) return { chromeIntegration, allowedTools, disallowedTools: launch.disallowedTools,
  settings: launch.settings && JSON.stringify(launch.settings) };
 const permissions = launch.settings?.permissions;
 const hostPermissions = permissions && typeof permissions === 'object' && !Array.isArray(permissions) ? permissions : {};
 return { chromeIntegration, allowedTools: [...(allowedTools ?? []), ...chromeTools], disallowedTools: launch.disallowedTools,
  settings: JSON.stringify({ ...launch.settings, permissions: { ...hostPermissions, defaultMode: 'dontAsk' } }) };
}

const chromeGuidance = [
 'Claude in Chrome is on for this run: it is the owner’s own Chrome, already signed in to their sites. Use it for everything in a browser: reading, searching, clicking, typing, filling forms, uploading and drafting.',
 'Before any post, send, publish, purchase, spend, deletion, or account or key creation: (1) read which account is signed in on that site; (2) call om_post_guard with the site origin, that account and the exact content, so the owner sees OM’s approval card “Posting as <account>”; (3) right before the final click, read the account again and call om_post_guard with recheck: true; (4) if the guard reports a mismatch or a change, stop and tell the owner. Use om_browser_handoff for payments.',
 'Only if Claude in Chrome tools are missing or report that the browser is disconnected or inaccessible, continue with om_browser_*.',
].join(' ');

export function nativeBrowserGuidance({ launch, enabled }: { launch: CliLaunch; enabled: boolean }): string {
 if (enabled) return chromeGuidance;
 return launch.browserFallbackGuidance ?? '';
}
