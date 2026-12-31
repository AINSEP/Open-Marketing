import { expect, it, vi } from 'vitest';
import { listModels } from '@jini-ai/agent-harness';
import { installedProvider } from './model-provider.fixture.js';
import { createModelDirectory, jiniModelLookup } from '../src/model-catalog.js';

vi.mock('@jini-ai/agent-harness', async () => ({
 ...await vi.importActual<typeof import('@jini-ai/agent-harness')>('@jini-ai/agent-harness'), listModels: vi.fn(),
}));

function fresh(result: Awaited<ReturnType<ReturnType<typeof jiniModelLookup>>>) {
 expect(result.kind).toBe('fresh');
 if (result.kind !== 'fresh') throw Error('Expected a fresh list');
 return result.models;
}

const declaration = { ...installedProvider({ provider: 'openai' }), endpoint: 'https://provider.test', label: 'Example', models: [] };
const context = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner' as const, ownerId: 'owner' }, traceId: 'trace', correlationId: 'request' };
const input = { context, pluginId: 'openai', connectionId: 'one', declaration };

it('uses Jini discovery at the declared origin, excludes reflected credentials and enriches only vendor models', async () => {
 vi.mocked(listModels).mockResolvedValueOnce({ ok: true, kind: 'success', latencyMs: 1,
  models: ['gpt-chat', 'gpt-new', 'gpt-picture', 'gpt-fixture-secret'].map(id => ({ id, label: id })) });
 const load = vi.fn(async () => ({ openai: { models: {
  'gpt-chat': { reasoning_options: [{ type: 'effort', values: ['high'] }], cost: { input: 1, output: 2 } },
  'gpt-picture': { modalities: { input: ['text'], output: ['image'] } },
 } } }));
 const lookup = jiniModelLookup({ now: () => 1000, load });
 const models = fresh(await lookup({ declaration, apiKey: 'fixture-secret', pluginId: 'openai' }));
 expect(listModels).toHaveBeenCalledWith(declaration.protocol, 'fixture-secret', declaration.endpoint);
 expect(models).toEqual([expect.objectContaining({ id: 'gpt-chat', pricing: expect.objectContaining({ inputUsdPerMTok: '1' }),
  efforts: [{ id: 'high', label: 'high', request: { reasoning_effort: 'high' } }] }), { id: 'gpt-new', label: 'gpt-new', efforts: [] }]);
 expect(load).toHaveBeenCalledTimes(1);
});

it('coalesces reads, keeps good data across outages and isolates changed connections and owners', async () => {
 let now = 0;
 const models = [{ id: 'new', label: 'New', efforts: [] }];
 const lookup = vi.fn().mockResolvedValueOnce(models).mockRejectedValue(new Error('fixture-secret'));
 const access = vi.fn(async () => ({ ok: true as const, value: { accessToken: 'fixture-secret' } }));
 const directory = createModelDirectory({ now: () => now, lookup, integrations: { access } });
 expect(await Promise.all([directory.read(input), directory.read(input)])).toEqual([models, models]);
 expect(await directory.read(input)).toEqual(models);
 expect(access).toHaveBeenCalledTimes(1);
 expect(lookup).toHaveBeenCalledWith({ declaration, pluginId: input.pluginId, apiKey: 'fixture-secret' });
 now = 299_999;
 expect(await directory.read(input)).toEqual(models);
 expect(lookup).toHaveBeenCalledTimes(1);
 now = 300_000;
 expect(await directory.read(input)).toEqual(models);
 expect(lookup).toHaveBeenCalledTimes(2);
 expect(await directory.read({ ...input, connectionId: 'two' })).toEqual([]);
 expect(await directory.read({ ...input, context: { ...context, scope: { ...context.scope, workspaceId: 'elsewhere' } } })).toEqual([]);
 directory.invalidate(input);
 lookup.mockResolvedValueOnce([]);
 expect(await directory.read(input)).toEqual([]);
 expect(lookup).toHaveBeenCalledTimes(5);
});

it('keeps supported efforts when a saved level retires and retains a saved model on a cold outage', async () => {
 const { populateProviders, selectedModel } = await import('../src/model-providers.js');
 const saved = { mode: 'model' as const, provider: input.pluginId, model: 'old', effort: 'retired', connectionId: null };
 const models = [{ id: 'old', label: 'Old', efforts: [{ id: 'high', label: 'High', request: {} }] }];
 const lookup = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(models);
 const directory = createModelDirectory({ now: () => 0, lookup, integrations: {
  async access() { return { ok: true, value: { accessToken: 'fixture' } }; },
 } });
 const read = () => populateProviders({ directory, context, saved, settings: saved, providers: [{ id: input.pluginId, declaration }],
  items: [{ pluginId: input.pluginId, connectionId: input.connectionId, status: 'saved' }] });
 const cold = await read();
 expect(selectedModel({ settings: saved, providers: cold }).ok).toBe(true);
 expect(selectedModel({ settings: { ...saved, model: 'arbitrary' }, providers: cold }).ok).toBe(false);
 directory.invalidate(input);
 const providers = await read();
 expect(selectedModel({ settings: saved, providers }).ok).toBe(true);
 expect(providers[0].declaration.models).toEqual(models);
});

it('drops reflected labels even when the credential contains JSON punctuation', async () => {
 const apiKey = 'fake"token';
 const lookup = jiniModelLookup({ now: () => 0, load: async () => ({}), list: async () => ({
  ok: true, kind: 'success', latencyMs: 1, models: [{ id: 'chat', label: apiKey }],
 }) });
 expect(fresh(await lookup({ declaration, apiKey, pluginId: input.pluginId }))).toEqual([]);
});

it('applies Jini budget levels to Google requests and keeps named levels separate', async () => {
 const lookup = jiniModelLookup({ now: () => 0, load: async () => ({ google: { models: {
  budget: { reasoning_options: [{ type: 'budget_tokens' }] }, named: { reasoning_options: [{ type: 'effort', values: ['high'] }] },
 } } }), list: async () => ({ ok: true, kind: 'success', latencyMs: 1, models: ['budget', 'named'].map(id => ({ id, label: id })) }) });
 const models = fresh(await lookup({ pluginId: 'google', declaration: { ...installedProvider({ provider: 'google' }), models: [] }, apiKey: 'fixture' }));
 expect(models?.[0].efforts.map(({ request }) => request)).toEqual([
  { generationConfig: { thinkingConfig: { thinkingBudget: 1024 } } },
  { generationConfig: { thinkingConfig: { thinkingBudget: 2048 } } },
  { generationConfig: { thinkingConfig: { thinkingBudget: 3072 } } },
 ]);
 expect(models?.[1].efforts[0]?.request).toEqual({ generationConfig: { thinkingConfig: { thinkingLevel: 'high' } } });
});

it('lists the newest published models first so the 64 limit drops the oldest, and keeps unpublished ids last', async () => {
 const old = [...Array(70).keys()].map(index => 'a-old-' + String(index).padStart(2, '0'));
 const ids = [...old, 'unlisted', 'z-new', 'z-new-pro'];
 const catalog = Object.fromEntries([...old.map(id => [id, { release_date: '2024-01-01' }]),
  ['z-new', { release_date: '2026-09-01' }], ['z-new-pro', { release_date: '2026-09-01' }]]);
 const lookup = jiniModelLookup({ now: () => 0, load: async () => ({ openai: { models: catalog } }),
  list: async () => ({ ok: true, kind: 'success', latencyMs: 1, models: ids.map(id => ({ id, label: id })) }) });
 const models = fresh(await lookup({ declaration, apiKey: 'fixture', pluginId: 'openai' }));
 expect(models?.slice(0, 3).map(({ id }) => id)).toEqual(['z-new', 'z-new-pro', 'a-old-00']);
 expect(models).toHaveLength(64);
 expect(models?.some(({ id }) => id === 'unlisted')).toBe(false);
});

it('offers no effort setting for an Anthropic model that only takes a thinking budget', async () => {
 const lookup = jiniModelLookup({ now: () => 0, load: async () => ({ anthropic: { models: {
  budget: { release_date: '2025-10-01', reasoning_options: [{ type: 'budget_tokens' }] },
  named: { release_date: '2025-09-01', reasoning_options: [{ type: 'effort', values: ['high'] }] },
 } } }), list: async () => ({ ok: true, kind: 'success', latencyMs: 1, models: ['budget', 'named'].map(id => ({ id, label: id })) }) });
 const models = fresh(await lookup({ pluginId: 'anthropic', declaration: { ...installedProvider({ provider: 'anthropic' }), models: [] }, apiKey: 'fixture' }));
 expect(models?.map(({ efforts }) => efforts.map(({ request }) => request))).toEqual([[], [{ output_config: { effort: 'high' } }]]);
});

it('uses the declared request path and omits undeclared effort forms', async () => {
 const lookup = jiniModelLookup({ now: () => 0, load: async () => ({ openai: { models: {
  named: { reasoning_options: [{ type: 'effort', values: ['extra'] }] },
  budget: { reasoning_options: [{ type: 'budget_tokens' }] },
 } } }), list: async () => ({ ok: true, kind: 'success', latencyMs: 1, models: ['named', 'budget'].map(id => ({ id, label: id })) }) });
 const source = { pluginId: input.pluginId, apiKey: 'fixture' };
 const custom = { ...declaration, reasoning: { effortPath: ['options', 'level'] } };
 const models = fresh(await lookup({ ...source, declaration: custom }));
 expect(models?.[0].efforts).toEqual([{ id: 'extra', label: 'extra', request: { options: { level: 'extra' } } }]);
 expect(models?.[1].efforts).toEqual([]);
 const legacy = fresh(await lookup({ ...source, declaration: { ...declaration, reasoning: undefined } }));
 expect(legacy?.[0].efforts).toEqual([]);
});

it('returns unavailable without listing deployments on an unsupported inference endpoint', async () => {
 const list = vi.fn();
 const lookup = jiniModelLookup({ now: () => 0, list });
 expect(await lookup({ pluginId: 'azure', declaration: { ...declaration, protocol: 'azure' }, apiKey: 'fixture' })).toEqual({ kind: 'unsupported' });
 expect(list).not.toHaveBeenCalled();
});

it('records one fallback per failed shared refresh even with a throwing recorder', async () => {
 let now = 0;
 const error = Error('private');
 const record = vi.fn(() => { throw Error('offline'); });
 const models = [{ id: 'old', label: 'Old', efforts: [] }];
 const directory = createModelDirectory({ now: () => now, reporter: { record },
  lookup: vi.fn().mockResolvedValueOnce(models).mockRejectedValue(error),
  integrations: { access: vi.fn().mockResolvedValue({ ok: true, value: { accessToken: 'private' } }) } });
 expect(await directory.read(input)).toEqual(models);
 now = 300_000;
 expect(await Promise.all([directory.read(input), directory.read(input)])).toEqual([models, models]);
 expect(record.mock.calls).toEqual([[{ error, operation: 'model.catalog', step: 'list failed, stale fallback' }]]);
});

it('distinguishes a failed list from an unsupported endpoint', async () => {
 const error = Error('private');
 const lookup = jiniModelLookup({ now: () => 0, list: async () => { throw error; } });
 expect(await lookup({ ...input, apiKey: 'private' })).toEqual({ kind: 'failed', error });
});

it('keeps the provider refusal kind without copying its detail to the fallback step', async () => {
 const record = vi.fn();
 const lookup = jiniModelLookup({ now: () => 0, list: async () => ({
  ok: false, kind: 'rate_limited', status: 429, latencyMs: 1, detail: 'private',
 }) });
 const directory = createModelDirectory({ reporter: { record }, lookup, now: () => 0,
  integrations: { access: vi.fn().mockResolvedValue({ ok: true, value: { accessToken: 'fixture' } }) } });
 expect(await directory.read(input)).toEqual([]);
 expect(record).toHaveBeenCalledWith(expect.objectContaining({ step: 'rate_limited, empty fallback' }));
});

it('treats unsupported protocols returned by the provider as unsupported', async () => {
 const lookup = jiniModelLookup({ now: () => 0, list: async () => ({ ok: false, kind: 'unsupported_protocol', latencyMs: 1 }) });
 expect(await lookup({ ...input, apiKey: 'fixture' })).toEqual({ kind: 'unsupported' });
});
