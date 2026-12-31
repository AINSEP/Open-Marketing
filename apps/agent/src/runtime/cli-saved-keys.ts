/** Saved CLI provider keys, resolved by Jini's own resolver so its naming, checks and limits apply.
 * Values go to the probe and the spawned CLI only: never logged, cached or returned over a route.
 */
import { AGENT_DEFS } from '@jini-ai/agent-runtime';
import { createProviderEnvResolver, type ProviderEnvResolution, type SavedProviderKeySource } from '@jini-ai/agent-runtime/provider-env';

type Values = Record<string, Record<string, string>>;
const nothing: ProviderEnvResolution = { values: {}, diagnostics: [] };

/** OM resolves its own opted-in names, so this resolver reads the saved keys and nothing else.
 * A failed read is reported per name by Jini, without error text.
 */
export async function readSavedKeys(required: { savedKeys?: SavedProviderKeySource }): Promise<ProviderEnvResolution> {
 if (!required.savedKeys) return nothing;
 return createProviderEnvResolver({ cliProviderKeys: {}, baseEnv: {}, loginShell: null }, { savedKeys: required.savedKeys }).resolve();
}

/** A saved key wins. One that exists but cannot be read also blocks every other value under its names,
 * so a CLI never silently runs on a different key from the one the person saved.
 */
export function overlaySavedKeys(required: { selected: Values; saved: ProviderEnvResolution }): Values {
 const merged: Values = { ...required.selected };
 for (const { agentId, name, code } of required.saved.diagnostics) {
  if (code !== 'PROVIDER_ENV_SAVED_KEY_UNREADABLE' || !name) continue;
  const blocked = new Set([name, ...aliases({ agentId, name })]);
  merged[agentId] = Object.fromEntries(Object.entries(merged[agentId] ?? {}).filter(([key]) => !blocked.has(key)));
 }
 for (const [agentId, values] of Object.entries(required.saved.values)) merged[agentId] = { ...merged[agentId], ...values };
 return merged;
}
function aliases({ agentId, name }: { agentId: string; name: string }): readonly string[] {
 const keys = AGENT_DEFS.find(def => def.id === agentId)?.providerKeys ?? [];
 return keys.find(key => key.envName === name)?.alsoReadFrom ?? [];
}
