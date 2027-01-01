import assert from 'node:assert/strict';
import { test } from 'node:test';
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
