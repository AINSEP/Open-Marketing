/** Installed model declarations; discovery never reads credentials or executes provider code. */
import { modelProviderSchema } from '@open-marketing/contracts';
import type { AssistantSettings, CallContext, IntegrationSummary, ModelProvider, Outcome } from '@open-marketing/contracts';
import { discoverAgentPlugins, mapEnabledAgentPlugins, type AgentPluginDiscovery, type AgentPluginReaders } from './agent-plugin-discovery.js';
import { localFailure } from './composition/local-auth.js';
import type { ModelDirectory } from './model-catalog.js';

type Provider = { id: string; declaration: ModelProvider; saved?: AssistantSettings };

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

type CatalogInput = {
 context: CallContext; directory?: ModelDirectory; items: IntegrationSummary[];
 settings?: AssistantSettings; saved?: AssistantSettings;
};

/** Only previously persisted settings or an accepted run may retain an absent choice. */
function withSavedModel({ declaration, saved }: { declaration: ModelProvider; saved: AssistantSettings }): ModelProvider {
 if (declaration.models.some(model => model.id === saved.model)) return declaration;
 const model = { id: saved.model, label: saved.model, efforts: [] };
 return { ...declaration, models: [...declaration.models.slice(0, 63), model] };
}

/** A frozen run may use the protocol default for a retired effort. Keep the picker inventory intact. */
export function retainSelection({ declaration, saved }: { declaration: ModelProvider; saved: AssistantSettings }): ModelProvider {
 const existing = declaration.models.find(model => model.id === saved.model);
 if (!existing) return withSavedModel({ declaration, saved });
 if (!saved.effort || existing.efforts.some(option => option.id === saved.effort)) return declaration;
 return { ...declaration, models: declaration.models.map(model => model === existing ? { ...existing, efforts: [] } : model) };
}

function savedForProvider({ saved, items }: CatalogInput, { id }: Provider) {
 if (saved?.mode !== 'model') return undefined;
 if (saved.provider) return saved.provider === id ? saved : undefined;
 // Older rows may have only a connection ID. Never infer ownership from provider ordering.
 const matches = items.filter(item => item.connectionId === saved.connectionId);
 return matches.length === 1 && matches[0].pluginId === id ? saved : undefined;
}

async function populate(input: CatalogInput, provider: Provider): Promise<Provider> {
 const { id, declaration } = provider;
 if (declaration.models.length) return provider;
 const selected = input.settings?.provider === id ? input.settings.connectionId : undefined;
 const matches = input.items.filter(item => item.pluginId === id && item.status === 'saved' && (!selected || selected === item.connectionId));
 if (matches.length !== 1 || !input.directory) return provider;
 const models = await input.directory.read({ context: input.context, pluginId: id, connectionId: matches[0].connectionId, declaration });
 const saved = savedForProvider(input, provider);
 const live = { ...declaration, models };
 return { id, saved, declaration: saved ? withSavedModel({ declaration: live, saved }) : live };
}

export function populateProviders(input: CatalogInput & { providers: Provider[] }) {
 return Promise.all(input.providers.map(provider => populate(input, provider)));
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
 const retained = provider.saved?.model === settings.model && provider.saved.effort === settings.effort;
 if (!model || !retained && settings.effort !== undefined && model.efforts.length > 0 && !model.efforts.some(effort => effort.id === settings.effort)) {
  return localFailure({ code: 'invalid_input', message: 'Unknown model or effort' });
 }
 return { ok: true, value: { provider: provider.id, declaration: provider.declaration, model } };
}
