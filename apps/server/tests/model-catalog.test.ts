import { expect, it, vi } from 'vitest';
import { listProviderModels } from '@jini-ai/agent-runtime/harness-hooks';
import { createModelDirectory, jiniModelLookup } from '../src/model-catalog.js';

const declaration = { protocol: 'openai' as const, endpoint: 'https://provider.test', label: 'Example', models: [] };
const context = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner' as const, ownerId: 'owner' }, traceId: 'trace', correlationId: 'request' };
const input = { context, pluginId: 'openai', connectionId: 'one', declaration };

it('uses Jini discovery at the declared origin, excludes reflected credentials and enriches only vendor models', async () => {
 const send = vi.fn(async () => Response.json({ data: ['gpt-chat', 'gpt-new', 'gpt-picture', 'gpt-fixture-secret', 'text-embedding-3-small'].map(id => ({ id })) }));
 const load = vi.fn(async () => ({ openai: { models: {
  'gpt-chat': { reasoning_options: [{ type: 'effort', values: ['high'] }], cost: { input: 1, output: 2 } },
  'gpt-picture': { modalities: { input: ['text'], output: ['image'] } },
 } } }));
 const lookup = jiniModelLookup({ now: () => 1000, load, list: args => listProviderModels(args, {
  dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }], fetchFn: send,
 }) });
 const models = await lookup({ declaration, apiKey: 'fixture-secret', pluginId: 'openai' });
 expect(send).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ redirect: 'error' }));
 expect(String(Reflect.get(send.mock.calls[0], '0'))).toBe('https://provider.test/v1/models');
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
 now += 600_001;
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
 expect(await lookup({ declaration, apiKey, pluginId: input.pluginId })).toEqual([]);
});

it('applies Jini budget levels to Google requests and keeps named levels separate', async () => {
 const lookup = jiniModelLookup({ now: () => 0, load: async () => ({ google: { models: {
  budget: { reasoning_options: [{ type: 'budget_tokens' }] }, named: { reasoning_options: [{ type: 'effort', values: ['high'] }] },
 } } }), list: async () => ({ ok: true, kind: 'success', latencyMs: 1, models: ['budget', 'named'].map(id => ({ id, label: id })) }) });
 const models = await lookup({ pluginId: 'google', declaration: { ...declaration, protocol: 'google' }, apiKey: 'fixture' });
 expect(models?.[0].efforts.at(-1)?.request).toEqual({ generationConfig: { thinkingConfig: { thinkingBudget: 3072 } } });
 expect(models?.[1].efforts[0]?.request).toEqual({ generationConfig: { thinkingConfig: { thinkingLevel: 'high' } } });
});

it('lists the newest published models first so the 64 limit drops the oldest, and keeps unpublished ids last', async () => {
 const old = [...Array(70).keys()].map(index => 'a-old-' + String(index).padStart(2, '0'));
 const ids = [...old, 'unlisted', 'z-new', 'z-new-pro'];
 const catalog = Object.fromEntries([...old.map(id => [id, { release_date: '2024-01-01' }]),
  ['z-new', { release_date: '2026-09-01' }], ['z-new-pro', { release_date: '2026-09-01' }]]);
 const lookup = jiniModelLookup({ now: () => 0, load: async () => ({ openai: { models: catalog } }),
  list: async () => ({ ok: true, kind: 'success', latencyMs: 1, models: ids.map(id => ({ id, label: id })) }) });
 const models = await lookup({ declaration, apiKey: 'fixture', pluginId: 'openai' });
 expect(models?.slice(0, 3).map(({ id }) => id)).toEqual(['z-new', 'z-new-pro', 'a-old-00']);
 expect(models).toHaveLength(64);
 expect(models?.some(({ id }) => id === 'unlisted')).toBe(false);
});

it('offers no effort setting for an Anthropic model that only takes a thinking budget', async () => {
 const lookup = jiniModelLookup({ now: () => 0, load: async () => ({ anthropic: { models: {
  budget: { release_date: '2025-10-01', reasoning_options: [{ type: 'budget_tokens' }] },
  named: { release_date: '2025-09-01', reasoning_options: [{ type: 'effort', values: ['high'] }] },
 } } }), list: async () => ({ ok: true, kind: 'success', latencyMs: 1, models: ['budget', 'named'].map(id => ({ id, label: id })) }) });
 const models = await lookup({ pluginId: 'anthropic', declaration: { ...declaration, protocol: 'anthropic' }, apiKey: 'fixture' });
 expect(models?.map(({ efforts }) => efforts.map(({ request }) => request))).toEqual([[], [{ output_config: { effort: 'high' } }]]);
});
