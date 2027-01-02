import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

const Database = createRequire(new URL('../../apps/server/package.json', import.meta.url))('better-sqlite3');
const naming = 'You are a title generator. You output ONLY a thread title.';
const question = 'Generate a title for this conversation:';
/** Where each protocol puts the instructions, and the address it uses. Each title ends its stream the way the server's broker expects. */
const titles = {
  openai: { path: '/v1/chat/completions', body: { model: 'example', messages: [{ role: 'system', content: naming }, { role: 'user', content: question }] }, end: '[DONE]' },
  anthropic: { path: '/v1/messages', body: { model: 'example', system: [{ type: 'text', text: naming }], messages: [{ role: 'user', content: question }] }, end: '"message_stop"' },
  google: { path: '/v1beta/models/example:streamGenerateContent?alt=sse', body: { systemInstruction: { parts: [{ text: naming }] }, contents: [{ role: 'user', parts: [{ text: question }] }] }, end: '"finishReason":"STOP"' },
};
const step = { model: 'example', messages: [{ role: 'user', content: 'Hello' }], tools: [{ type: 'function', function: { name: 'tool' } }] };

/** The app's own usage table: one intent when a request starts, one completion when it ends. */
function fixture({ t, protocol = 'openai', live }) {
  const directory = mkdtempSync(join(tmpdir(), 'om-e2e-model-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const files = { db: join(directory, 'om.sqlite'), capture: join(directory, 'capture') };
  const db = new Database(files.db);
  t.after(() => db.close());
  db.exec('CREATE TABLE om_model_usage(request_id TEXT, kind TEXT, run_id TEXT, evidence_json TEXT)');
  const record = ({ id, kind }) => db.prepare('INSERT INTO om_model_usage VALUES (?,?,?,?)')
    .run(id, kind, 'run', kind === 'completion' ? JSON.stringify({ usage: { input: 1, output: 1 } }) : null);
  const config = { live, turns: [], fixtureOrigin: 'http://127.0.0.1:1', priorMicros: 0, maxMicros: 1_000_000,
    model: { protocol, endpoint: provider.endpoint, model: 'example', pricing: { inputUsdPerMTok: '1', outputUsdPerMTok: '1' } } };
  const upstream = models.modelUpstream({ config, files, fault: ({ message }) => new Error(message) });
  const send = ({ path, body }) => upstream.send({ url: provider.endpoint + path, headers: { 'x-om-run-id': 'run' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  return { record, send };
}

for (const [protocol, { path, body, end }] of Object.entries(titles)) for (const live of [false, true]) {
  test(`a ${live ? 'live' : 'scripted'} ${protocol} run answers the title request itself, even while a step waits`, async t => {
    const vendor = Promise.withResolvers();
    const sent = t.mock.method(globalThis, 'fetch', () => vendor.promise);
    const f = fixture({ t, protocol, live });
    f.record({ id: 'step', kind: 'intent' });
    const waiting = live ? f.send({ path, body: { ...step, contents: step.messages } }) : undefined;
    f.record({ id: 'title', kind: 'intent' });
    const text = await (await f.send({ path, body })).text();
    assert(text.includes('Fixture title') && text.includes(end), text);
    f.record({ id: 'title', kind: 'completion' });
    vendor.resolve(new Response('', { headers: { 'content-type': 'text/event-stream' } }));
    await waiting;
    assert.equal(sent.mock.callCount(), live ? 1 : 0);
  });
}

test('a live step waits for the receipt of a request that has just ended, and is refused when none comes', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('', { headers: { 'content-type': 'text/event-stream' } }));
  const f = fixture({ t, live: true });
  const { path } = titles.openai;
  f.record({ id: 'step', kind: 'intent' });
  f.record({ id: 'title', kind: 'intent' });
  const dispatched = f.send({ path, body: step });
  setTimeout(() => f.record({ id: 'title', kind: 'completion' }), 200);
  await dispatched;
  // The step above never got its own receipt.
  f.record({ id: 'next', kind: 'intent' });
  await assert.rejects(f.send({ path, body: step }), /unpriced/);
});
