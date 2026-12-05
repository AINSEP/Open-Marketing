import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import type { installOwnedJsonAgent } from '@jini-ai/mcp';
import { z } from 'zod';

// Do not reuse JINI_DAEMON_TOKEN: unrelated personal connectors inherit this environment too.
const profileKey = 'OM_CLI_MCP_PROFILE';
const urlKey = 'OM_CLI_MCP_URL';
const tokenKey = 'OM_CLI_MCP_TOKEN';
const connectorEnvironment = z.object({
 [profileKey]: z.string().regex(/^om-[a-f0-9]{24}$/), [urlKey]: z.string().max(128), [tokenKey]: z.string().regex(/^[a-f0-9]{64}$/),
});

/** Carry only the existing run listener's capability, never the server's run or control credentials. */
export function cliStdioEnvironment({ profile, url, token }: { profile: string; url: string; token: string }) {
 return connectorEnvironment.parse({ [profileKey]: profile, [urlKey]: url, [tokenKey]: token });
}

/** Foreign profile entries exit before connecting to the single-session run listener. */
export function readCliStdioEnvironment({ profile, env }: { profile: string; env: NodeJS.ProcessEnv }) {
 if (env[profileKey] !== profile) return;
 const parsed = connectorEnvironment.parse(env);
 return { url: parsed[urlKey], token: parsed[tokenKey] };
}

type Install = typeof installOwnedJsonAgent;
export interface CliStdioRegistration {
 readonly profile: string;
 prepare(required: { agentId: string; allowed: boolean }): Promise<void>;
}

/** Register an env-free entry beside the user's existing entries. The profile name doubles as
 * the child-side selector so simultaneous profiles cannot claim each other's HTTP session.
 */
export function createCliStdioRegistration(required: {
 profileRoot: string; home: string; platform: NodeJS.Platform; command: string; entry: string; electron: boolean;
 install: Install; files: Parameters<Install>[0]['files'];
}): CliStdioRegistration {
 const profile = 'om-' + createHash('sha256').update(resolve(required.profileRoot)).digest('hex').slice(0, 24);
 const spec = { command: required.command, args: [required.entry, profile],
  env: required.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {} as Record<string, string> };
 return { profile, prepare: input => required.install({ ...input, spec, files: required.files,
  ctx: { home: required.home, platform: required.platform, serverName: profile } }) };
}
