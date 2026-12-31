import { fetchModelCatalog, getModelInfo, listModels, type ModelCatalog } from '@jini-ai/agent-harness';
import { listProviderModels } from '@jini-ai/agent-runtime/harness-hooks';
import { ModelCatalogCache } from '@jini-ai/agent-runtime/model-catalog/cache';
import { modelProviderSchema, type CallContext, type ModelProvider } from '@open-marketing/contracts';
import { z } from 'zod';
import { modelBrokerServiceId, type Integrations } from './integrations.js';

type Models = ModelProvider['models'];
type Source = { pluginId: string; declaration: ModelProvider };
/** Replace this adapter when Jini offers a combined live catalog. Null means discovery failed. */
export type ModelLookup = (input: Source & { apiKey: string }) => Promise<Models | null>;
type Read = Source & { context: CallContext; connectionId: string };
export type ModelDirectory = ReturnType<typeof createModelDirectory>;

const ttlMs = 5 * 60_000;
const row = z.object({ id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,255}$/), label: z.string().trim().min(1).max(256) });
const output = z.object({ modalities: z.object({ output: z.array(z.string()).min(1).max(32) }) });
const effort = z.string().regex(/^[a-z0-9_-]{1,40}$/i);
const published = z.object({ release_date: z.string().max(32) });
const modelSchema = modelProviderSchema.shape.models.unwrap().element;

function effortRequest({ protocol, id, budget }: { protocol: ModelProvider['protocol']; id: string; budget: boolean }): Models[number]['efforts'][number]['request'] {
 if (protocol === 'openai') return { reasoning_effort: id };
 if (protocol === 'anthropic') return { output_config: { effort: id } };
 if (protocol === 'google') {
  // Jini normalizes budget-only entries to three levels. Keep OM's previous low and high token limits.
  const thinkingConfig: Record<string, number | string> = budget ? { thinkingBudget: id === 'high' ? 3072 : id === 'medium' ? 2048 : 1024 } : { thinkingLevel: id };
  return { generationConfig: { thinkingConfig } };
 }
 return {};
}

type Metadata = { catalog: ModelCatalog; observedOn: string };
/** Listings are alphabetical; the picker keeps 64 and preselects the first. Newest first, unpublished ids last. */
function newestFirst(input: { models: z.infer<typeof row>[]; protocol: ModelProvider['protocol']; catalog: ModelCatalog }) {
 const released = ({ id }: { id: string }) => published.safeParse(input.catalog[input.protocol]?.models?.[id]).data?.release_date ?? '';
 return input.models.map(model => ({ model, date: released(model) }))
  .sort(({ date: a }, { date: b }) => b.localeCompare(a)).map(({ model }) => model);
}
async function enrich(input: { model: z.infer<typeof row>; protocol: Exclude<ModelProvider['protocol'], 'azure'>; metadata: Metadata }) {
 const { protocol, model, metadata: { catalog, observedOn } } = input;
 const entry = catalog[protocol]?.models?.[model.id];
 const known = output.safeParse(entry);
 if (known.success && !known.data.modalities.output.includes('text')) return null;
 const info = await getModelInfo(protocol, model.id, { loadCatalog: async () => catalog });
 const options = entry?.reasoning_options ?? [];
 const budget = !options.some(option => option.type === 'effort') && options.some(option => option.type === 'budget_tokens');
 // Only Google takes a budget here. Anthropic answers 400 to an effort setting on a budget-only model.
 const efforts = (budget && protocol !== 'google' ? [] : info?.effortLevels ?? []).slice(0, 8).filter(id => effort.safeParse(id).success)
  .map(id => ({ id, label: id, request: effortRequest({ protocol, id, budget }) }));
 const cost = info?.cost;
 const pricing = cost && { inputUsdPerMTok: String(cost.input), outputUsdPerMTok: String(cost.output),
  ...(cost.cacheRead === undefined ? {} : { cachedInputUsdPerMTok: String(cost.cacheRead) }),
  source: 'https://models.dev/api.json', observedOn };
 const parsed = modelSchema.safeParse({ ...model, efforts, ...(pricing && { pricing }) });
 return parsed.success ? parsed.data : { ...model, efforts };
}

// listModels delegates to listProviderModels. Always override the harness default origin.
const list: typeof listProviderModels = input => {
 switch (input.protocol) {
  case 'openai': case 'anthropic': case 'google': return listModels(input.protocol, input.apiKey, input.baseUrl);
  default: return listProviderModels(input);
 }
};

export function jiniModelLookup(required: { now(): number; list?: typeof list; load?: () => Promise<ModelCatalog> }): ModelLookup {
 // One public metadata download per interval, independent of the number of keys and model IDs.
 let cached: { until: number; data: Promise<Metadata> } | undefined;
 function metadata() {
  const now = required.now();
  if (!cached || cached.until <= now) {
   const observedOn = new Date(now).toISOString().slice(0, 10);
   const data = (required.load ?? fetchModelCatalog)().then(catalog => ({ catalog, observedOn })).catch(() => ({ catalog: {}, observedOn }));
   cached = { until: now + ttlMs, data };
  }
  return cached.data;
 }
 return async ({ declaration: { protocol, endpoint }, apiKey, pluginId }) => {
  const response = await (required.list ?? list)({ protocol, baseUrl: endpoint, apiKey });
  if (!response.ok || !response.models) return null;
  const models = response.models.slice(0, 2048).flatMap(value => {
   const parsed = row.safeParse(value);
   if (!parsed.success) return [];
   const { id, label } = parsed.data;
   return id.includes(apiKey) || label.includes(apiKey) ? [] : [parsed.data];
  });
  // A compatible protocol alone does not establish whose prices or capabilities apply.
  const data = pluginId === protocol && protocol !== 'azure' ? await metadata() : undefined;
  const ordered = data ? newestFirst({ models, protocol, catalog: data.catalog }) : models;
  const entries = await Promise.all(ordered.map(async model => {
   const bare = { ...model, efforts: [] };
   if (!data || protocol === 'azure') return bare;
   return enrich({ model, protocol, metadata: data }).catch(() => bare);
  }));
  return entries.filter(model => model !== null).slice(0, 64);
 };
}

export function createModelDirectory(required: { now(): number; lookup: ModelLookup; integrations: Pick<Integrations, 'access'> }) {
 function slot({ pluginId, context, connectionId, declaration }: Read) {
  let last: Models = [];
  const cache = new ModelCatalogCache<Models[number]>({
   clock: { nowMs: required.now }, merge: ({ live }) => live,
   async discover() {
    const service = { ...context, principal: { kind: 'service' as const, serviceId: modelBrokerServiceId } };
    const result = await required.integrations.access({ context: service, pluginId, connectionId });
    if (!result.ok || !result.value.accessToken) return [];
    const models = await required.lookup({ pluginId, declaration, apiKey: result.value.accessToken }).catch(() => null);
    if (models?.length) last = models;
    return last;
   },
  }, { ttlMs });
  return { pluginId, cache };
 }
 const slots = new Map<string, ReturnType<typeof slot>>();
 return {
  invalidate({ pluginId }: { pluginId: string }) {
   for (const [key, entry] of slots) if (entry.pluginId === pluginId) slots.delete(key);
  },
  async read(input: Read): Promise<Models> {
   const { context: { scope }, pluginId, connectionId, declaration } = input;
   const key = JSON.stringify([scope.ownerId, scope.workspaceId, pluginId, connectionId, declaration.protocol, declaration.endpoint]);
   const entry = slots.get(key) ?? slot(input);
   slots.set(key, entry);
   if (slots.size > 128) slots.delete(slots.keys().next().value!);
   return [...await entry.cache.get({ cacheKey: [key], fallback: [] })];
  },
 };
}
