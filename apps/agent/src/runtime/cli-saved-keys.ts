/** Saved CLI provider keys, resolved by Jini's own resolver so its naming, checks and limits apply.
 * Values go to the probe and the spawned CLI only: never logged, cached or returned over a route.
 */
import { createProviderEnvResolver, type SavedProviderKeySource } from '@jini-ai/agent-runtime/provider-env';

type Values = Record<string, Record<string, string>>;

/** OM resolves its own opted-in names, so this resolver reads the saved keys and nothing else.
 * A failed read yields no value; Jini drops the error text, which could echo a key.
 */
export async function readSavedKeys(required: { savedKeys?: SavedProviderKeySource }): Promise<Values> {
 if (!required.savedKeys) return {};
 const resolver = createProviderEnvResolver({ cliProviderKeys: {}, baseEnv: {}, loginShell: null }, { savedKeys: required.savedKeys });
 return (await resolver.resolve()).values;
}

/** A saved key wins over an inherited value of the same name. */
export function overlaySavedKeys(required: { selected: Values; saved: Values }): Values {
 const merged: Values = { ...required.selected };
 for (const [agentId, values] of Object.entries(required.saved)) merged[agentId] = { ...merged[agentId], ...values };
 return merged;
}
