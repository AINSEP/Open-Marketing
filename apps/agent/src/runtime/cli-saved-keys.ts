/** Saved CLI provider keys, resolved by Jini's own resolver so its naming, checks and limits apply.
 * Values go to the probe and the spawned CLI only: never logged, cached or returned over a route.
 */
import { createProviderEnvPolicy, createProviderEnvResolver, type CliProviderKeys, type LoginShellEnvReader,
 type ProviderEnvMap, type ProviderEnvSource, type SavedProviderKeySource } from '@jini-ai/agent-runtime/provider-env';

/** Keep all sources in one resolution so a failed saved read withholds matching inherited names.
 * Failures of the optional sources read as "unset". Jini drops error text, which could echo a key.
 */
export async function resolveCliKeys(required: { selection: CliProviderKeys; baseEnv: ProviderEnvMap;
 loginShell: LoginShellEnvReader | null; source?: ProviderEnvSource; savedKeys?: SavedProviderKeySource }) {
 const { selection, baseEnv, loginShell, source, savedKeys } = required;
 // OM's prefiltered opt-ins include names ending in _KEY as well as _API_KEY and _TOKEN.
 const policy = createProviderEnvPolicy({ patterns: [/_KEY$/] });
 const resolver = createProviderEnvResolver({ cliProviderKeys: selection, baseEnv, loginShell }, { savedKeys, source, policy });
 return (await resolver.resolve()).values;
}
