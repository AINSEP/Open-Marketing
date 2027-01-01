import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertCalls, inScriptOrder } from './evidence.mjs';
import * as models from './model.mjs';

const provider = { protocol: 'openai', endpoint: 'https://provider.test' };
const plugins = [{ id: 'fixture', provider }];

test('only scripted runs get a fixture model when the plugin has no static catalog', () => {
  const env = { OM_E2E_MODEL_PROVIDER: 'fixture', OM_E2E_MODEL: 'example' };
  assert.equal(models.selectModel({ plugins, env, live: false }).model, 'fixture-chat');
  assert.throws(() => models.selectModel({ plugins, env, live: true }), /pricing/);
});

test('the live dispatch cap refuses missing rates before checking prior receipts', async () => {
  const config = { live: true, model: { ...provider, model: 'example' } };
  const upstream = models.modelUpstream({ config, files: {}, fault: ({ message }) => new Error(message) });
  await assert.rejects(upstream.send({ url: provider.endpoint + '/v1/chat/completions', headers: {}, body: '{"messages":[]}' }), /unpriced/);
});

test('calls of one step may be recorded in any order, but steps may not swap', () => {
  const call = ({ id, input = {} }) => ({ name: 'execute_delegated_tool', input: { toolId: id, input } });
  const turns = [{ calls: [call({ id: 'a' }), call({ id: 'b', input: { n: 1 } }), call({ id: 'b', input: { n: 2 } })] }, { calls: [call({ id: 'c' })] }, { text: ['Done'] }];
  const ran = ({ name, input = {} }) => ({ name, input });
  const expected = [{ name: 'a' }, { name: 'b', input: { n: 1 } }, { name: 'b', input: { n: 2 } }, { name: 'c' }];
  const [a, first, second, c] = [ran({ name: 'a' }), ran({ name: 'b', input: { n: 1 } }), ran({ name: 'b', input: { n: 2 } }), ran({ name: 'c' })];
  assertCalls({ calls: inScriptOrder({ calls: [second, a, first, c], turns }), expected });
  assert.throws(() => assertCalls({ calls: inScriptOrder({ calls: [c, a, first, second], turns }), expected }), /Missing ordered/);
  assert.throws(() => assertCalls({ calls: inScriptOrder({ calls: [a, first, c], turns }), expected }), /Missing ordered/);
});
