import { report, type Reporter } from './observability/evidence.js';
import { fetchModelCatalog, getModelInfo, listModels, type ModelCatalog } from '@jini-ai/agent-harness';
import { modelProviderSchema, type CallContext, type ModelProvider } from '@open-marketing/contracts';
import { z } from 'zod';
import { modelBrokerServiceId, type Integrations } from './integrations.js';

type Models = ModelProvider['models'];
type Source = { pluginId: string; declaration: ModelProvider };
/** Replace this adapter when Jini offers a combined live catalog. Null means discovery failed. */
type Discovery = { kind: 'fresh'; models: Models } | { kind: 'failed'; error: unknown; reason?: string } | { kind: 'unsupported' };
export type ModelLookup = (input: Source & { apiKey: string }) => Promise<Discovery | Models | null>;
type Read = Source & { context: CallContext; connectionId: string };
export type ModelDirectory = ReturnType<typeof createModelDirectory>;

const ttlMs = 5 * 60_000;
const row = z.object({ id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,255}$/), label: z.string().trim().min(1).max(256) });
const output = z.object({ modalities: z.object({ output: z.array(z.string()).min(1).max(32) }) });
const effort = z.string().regex(/^[a-z0-9_-]{1,40}$/i);
const published = z.object({ release_date: z.string().max(32) });
const modelSchema = modelProviderSchema.shape.models.unwrap().element;

type Protocol = Exclude<ModelProvider['protocol'], 'azure'>;
type Reasoning = ModelProvider['reasoning'];
type Request = Models[number]['efforts'][number]['request'];

function effortRequest({ reasoning, id, budget }: { reasoning: Reasoning; id: string; budget: boolean }): Request | undefined {
 const path = budget ? reasoning?.budget?.path : reasoning?.effortPath;
 if (!path) return undefined;
 const tokens: Record<string, number> = reasoning?.budget?.tokens ?? {};
 const value = budget ? tokens[id] : id;
 if (typeof value !== 'string' && typeof value !== 'number') return undefined;
 let request: Request = { [path[path.length - 1]]: value };
 for (const key of path.slice(0, -1).reverse()) request = { [key]: request };
 return request;
}

type Metadata = { catalog: ModelCatalog; observedOn: string };
/** Listings are alphabetical; the picker keeps 64 and preselects the first. Newest first, unpublished ids last. */
function newestFirst(input: { models: z.infer<typeof row>[]; protocol: ModelProvider['protocol']; catalog: ModelCatalog }) {
 const released = ({ id }: { id: string }) => published.safeParse(input.catalog[input.protocol]?.models?.[id]).data?.release_date ?? '';
 return input.models.map(model => ({ model, date: released(model) }))
  .sort(({ date: a }, { date: b }) => b.localeCompare(a)).map(({ model }) => model);
}
async function enrich(input: { model: z.infer<typeof row>; protocol: Protocol; metadata: Metadata; reasoning: Reasoning }) {
 const { protocol, model, metadata: { catalog, observedOn } } = input;
 const entry = catalog[protocol]?.models?.[model.id];
 const known = output.safeParse(entry);
 if (known.success && !known.data.modalities.output.includes('text')) return null;
 const info = await getModelInfo(protocol, model.id, { loadCatalog: async () => catalog });
 const options = entry?.reasoning_options ?? [];
 const budget = !options.some(option => option.type === 'effort') && options.some(option => option.type === 'budget_tokens');
 const efforts = (info?.effortLevels ?? []).slice(0, 8).filter(id => effort.safeParse(id).success).flatMap(id => {
  const request = effortRequest({ reasoning: input.reasoning, id, budget });
  return request ? [{ id, label: id, request }] : [];
 });
 const cost = info?.cost;
 const pricing = cost && { inputUsdPerMTok: String(cost.input), outputUsdPerMTok: String(cost.output),
  ...(cost.cacheRead === undefined ? {} : { cachedInputUsdPerMTok: String(cost.cacheRead) }),
  source: 'https://models.dev/api.json', observedOn };
 const parsed = modelSchema.safeParse({ ...model, efforts, ...(pricing && { pricing }) });
 return parsed.success ? parsed.data : { ...model, efforts };
}

type List = (input: { protocol: Protocol; apiKey: string; baseUrl: string }) => ReturnType<typeof listModels>;
const listReason = z.enum(['auth_failed', 'forbidden', 'not_found_model', 'invalid_model_id', 'invalid_base_url',
 'rate_limited', 'upstream_unavailable', 'timeout', 'no_models', 'unknown']);
const list: List = ({ protocol, apiKey, baseUrl }) => listModels(protocol, apiKey, baseUrl);

function cachedRead<T>({ now, load }: { now(): number; load(): Promise<T> }) {
 let until = 0;
 let pending = false;
 let data: Promise<T> | undefined;
 return () => {
  const time = now();
  if (!data || (!pending && time >= until)) {
   until = time + ttlMs;
   pending = true;
   data = Promise.resolve().then(load).finally(() => { pending = false; });
  }
  return data;
 };
}

export function jiniModelLookup(required: { now(): number; list?: List; load?: () => Promise<ModelCatalog> }): (input: Parameters<ModelLookup>[0]) => Promise<Discovery> {
 // One public metadata download per interval, independent of the number of keys and model IDs.
 const metadata = cachedRead<Metadata>({ now: required.now, async load() {
  const observedOn = new Date(required.now()).toISOString().slice(0, 10);
  const catalog = await (required.load ?? fetchModelCatalog)().catch(() => /* Model IDs remain usable without public price metadata. */ ({}));
  return { catalog, observedOn };
 } });
 const discover = async ({ declaration: { protocol, endpoint, reasoning }, apiKey, pluginId }: Parameters<ModelLookup>[0]): Promise<Discovery> => {
  // Inference endpoints cannot list Azure deployments.
  if (protocol === 'azure') return { kind: 'unsupported' };
  const response = await (required.list ?? list)({ protocol, baseUrl: endpoint, apiKey });
  if (response.kind === 'unsupported_protocol') return { kind: 'unsupported' };
  if (!response.ok || !response.models) return { kind: 'failed', error: response, reason: listReason.catch('unknown').parse(response.kind) };
  const models = response.models.slice(0, 2048).flatMap(value => {
   const parsed = row.safeParse(value);
   if (!parsed.success) return [];
   const { id, label } = parsed.data;
   return id.includes(apiKey) || label.includes(apiKey) ? [] : [parsed.data];
  });
  // A compatible protocol alone does not establish whose prices or capabilities apply.
  const data = pluginId === protocol ? await metadata() : undefined;
  const ordered = data ? newestFirst({ models, protocol, catalog: data.catalog }) : models;
  const entries = await Promise.all(ordered.map(async model => {
   const bare = { ...model, efforts: [] };
   if (!data) return bare;
   return enrich({ model, protocol, metadata: data, reasoning }).catch(() => /* A single missing description must not hide a listed model. */ bare);
  }));
  return { kind: 'fresh', models: entries.filter(model => model !== null).slice(0, 64) };
 };
 return async input => {
  try { return await discover(input); }
  catch (error) { return { kind: 'failed', error }; }
 };
}

export function createModelDirectory(required: { reporter?: Reporter; now(): number; lookup: ModelLookup; integrations: Pick<Integrations, 'access'> }) {
 function slot({ pluginId, context, connectionId, declaration }: Read) {
  let last: Models = [];
  function fallback({ error, reason }: { error: unknown; reason: string }) {
   report({ reporter: required.reporter, operation: 'model.catalog', error, step: reason + (last.length ? ', stale fallback' : ', empty fallback') });
   return last;
  }
  async function refresh({ apiKey }: { apiKey: string }) {
   try {
    const result = await required.lookup({ pluginId, declaration, apiKey });
    if (!result) return fallback({ error: result, reason: 'list failed' });
    if ('kind' in result && result.kind === 'unsupported') return fallback({ error: result, reason: 'unsupported' });
    if ('kind' in result && result.kind === 'failed') return fallback({ error: result.error, reason: result.reason ?? 'list failed' });
    const models = 'kind' in result ? result.models : result;
    if (!models.length) return fallback({ error: undefined, reason: 'empty list' });
    last = models;
    return last;
   } catch (error) {
    /* A failed refresh keeps the last successful list for this connection. */
    return fallback({ error, reason: 'list failed' });
   }
  }
  const cache = cachedRead({ now: required.now, async load() {
   const service = { ...context, principal: { kind: 'service' as const, serviceId: modelBrokerServiceId } };
   try {
    const result = await required.integrations.access({ context: service, pluginId, connectionId });
    if (result.ok && result.value.accessToken) return refresh({ apiKey: result.value.accessToken });
    report({ reporter: required.reporter, operation: 'model.catalog', error: result.ok ? undefined : result.error, step: 'access failed' });
   } catch (error) {
    report({ reporter: required.reporter, operation: 'model.catalog', error, step: 'access failed' });
   }
   return [];
  } });
  return { pluginId, cache };
 }
 const slots = new Map<string, ReturnType<typeof slot>>();
 return {
  invalidate({ pluginId }: { pluginId: string }) {
   for (const [key, entry] of slots) if (entry.pluginId === pluginId) slots.delete(key);
  },
  async read(input: Read): Promise<Models> {
   const { context: { scope }, pluginId, connectionId, declaration } = input;
   const key = JSON.stringify([scope.ownerId, scope.workspaceId, pluginId, connectionId, declaration.protocol, declaration.endpoint, declaration.reasoning]);
   const entry = slots.get(key) ?? slot(input);
   slots.set(key, entry);
   if (slots.size > 128) slots.delete(slots.keys().next().value!);
   return [...await entry.cache().catch(() => /* Discovery failure leaves the saved selection available. */ [])];
  },
 };
}

/** Verification deliberately bypasses the model cache and does not fetch public pricing. */
export function probeModelCredential(input: { protocol: Protocol; apiKey: string; endpoint?: string }) {
 return listModels(input.protocol, input.apiKey, input.endpoint);
}
