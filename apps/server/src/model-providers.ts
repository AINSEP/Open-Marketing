/** Installed model declarations; discovery never reads credentials or executes provider code. */
import { modelProviderSchema } from '@open-marketing/contracts';
import type { AssistantSettings, CallContext, ModelProvider, Outcome } from '@open-marketing/contracts';
import { discoverAgentPlugins, mapEnabledAgentPlugins, type AgentPluginDiscovery, type AgentPluginReaders } from './agent-plugin-discovery.js';
import { localFailure } from './composition/local-auth.js';

type Provider = { id: string; declaration: ModelProvider };

/** Read current enabled/admitted declarations, isolating corrupt packages; at most 32 runtimes.
 * @example await readModelProviders({ context, addons });
 * @complexity <=1000 candidates, with at most 32 providers returned.
 */
export async function readModelProviders(required: { context: CallContext; addons?: AgentPluginReaders; discovery?: AgentPluginDiscovery }): Promise<Outcome<Provider[]>> {
 const discovery = required.discovery ?? discoverAgentPlugins({ context: required.context, readers: required.addons });
 const providers = await mapEnabledAgentPlugins({ discovery, read: ({ pluginId }) => readProvider({ discovery, pluginId }) });
 return providers.ok ? { ok: true, value: providers.value.filter(provider => provider !== undefined).slice(0, 32) } : providers;
}

/** Tainted package errors affect only that package; no raw metadata is exposed in errors/logs. */
export async function readProvider(required: { discovery: Pick<AgentPluginDiscovery, 'state'>; pluginId: string }): Promise<Provider | undefined> {
 try {
  const state = await required.discovery.state(required);
  if (!state?.enabled || !Array.isArray(state.metadata.provides) || !state.metadata.provides.includes('model')) return undefined;
  const declaration = modelProviderSchema.safeParse(state.metadata.modelProvider);
  return declaration.success ? { id: required.pluginId, declaration: declaration.data } : undefined;
 } catch { /* An unreadable declaration cannot advertise a model provider. */ return undefined; }
}

/** Explicit provider selection, or unique declared model identity for legacy rows. Never choose the first.
 * @example selectedModel({ settings, providers });
 * @complexity O(providers * models), bounded to 32 * 64; pure, typed invalid/unavailable outcomes.
 */
export function selectedModel(required: { settings: AssistantSettings; providers: readonly Provider[] }): Outcome<{ provider: string; declaration: ModelProvider; model: ModelProvider['models'][number] }> {
 const { settings } = required;
 const candidates = required.providers.filter(provider => settings.provider === undefined
  ? provider.declaration.models.some(model => model.id === settings.model) : provider.id === settings.provider);
 if (candidates.length !== 1) return localFailure({ code: 'unavailable', message: 'Model provider unavailable or ambiguous' });
 const provider = candidates[0];
 const model = provider.declaration.models.find(model => model.id === settings.model);
 if (!model || settings.effort !== undefined && !model.efforts.some(effort => effort.id === settings.effort)) {
  return localFailure({ code: 'invalid_input', message: 'Unknown model or effort' });
 }
 return { ok: true, value: { provider: provider.id, declaration: provider.declaration, model } };
}
