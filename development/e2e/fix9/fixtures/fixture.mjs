import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createNodeAgentEffects } from '../../../../apps/server/dist/composition/agent.js';
import { processChannel } from '../../../../apps/server/dist/composition/desktop-bridge.js';
import { bootServer } from '../../../../apps/server/dist/composition/index.js';
import { createNodeBootIo } from '../../../../apps/server/dist/composition/serve.js';
import { loopback, paths, root } from '../../environment.mjs';
import { awaitRelease, modelUpstream } from '../../model.mjs';
import { probeExactPickerModel } from '../../../../apps/agent/tests/support/f9-picker-probe.mjs';

const env = process.env;
const state = env.OM_STATE_ROOT;
const files = paths({ state });
const config = JSON.parse(await readFile(files.config, 'utf8'));
// Keep fixture time stopped during package seeding, so machine contention cannot
// consume the one-use browser bootstrap before the harness has its URL.
const bootTime = Date.now();
let readyAt;
const clock = { now: () => bootTime + (readyAt === undefined ? 0 : Date.now() - readyAt) };
const ids = { next: () => randomUUID() };
const mark = ({ name, data = '' }) => writeFile(join(state, name), String(data), { mode: 0o600 });
const gate = ({ name, signal }) => awaitRelease({ file: join(state, name), signal, exists: existsSync });
const fault = ({ message }) => new Error(message);
const refuse = async () => { throw fault({ message: 'Fix 9 fixture refused external I/O' }); };

const io = createNodeBootIo({ projectRoot: root, studioRoot: env.OM_FIX9_STUDIO_ROOT ?? join(root, 'apps/studio/dist'), ready({ studioUrl }) {
  loopback({ address: studioUrl });
  readyAt = Date.now();
  process.stdout.write('OM_READY ' + JSON.stringify({ studioUrl }) + '\n');
} });
// Real package install/discovery, but only the two declared model packages used here.
// The separate fixture in addons.test.ts gates all 30 synthetic packages.
const addonEffects = io.addonEffects;
io.addonEffects = ({ ...input }) => {
  const effects = addonEffects(input);
  return { ...effects, filesystem: { ...effects.filesystem, readdir: bindFixtureEntries({ readdir: effects.filesystem.readdir }) } };
};
function bindFixtureEntries({ readdir }) {
  /** @type {typeof import('node:fs/promises').readdir} */
  const read = (path, options) => readFixtureEntries({ path, readdir }, { options });
  return read;
}
async function readFixtureEntries({ path, readdir }, { options } = {}) {
  const entries = await readdir(path, options);
  if (path !== join(root, 'content/agent-plugins')) return entries;
  return entries.filter(({ name }) => name === 'openai' || name === 'google');
}
io.agentPlugins.fetch = refuse;
io.addonFederation.exchange.send = refuse;
io.addonFederation.openStdio = refuse;
io.oauth.fetchFn = refuse;
io.oauth.pluginExchangeGet = refuse;
async function waitForModelRelease({ signal }) {
  // Leave the public transport's deadlines at real time during the no-progress rehearsal.
  if (config.stall) {
    await wait(120_000, undefined, { signal });
    throw new Error('Fixture model hold expired');
  }
  await gate({ name: 'release-model', signal });
}
io.modelLookup = async ({ pluginId }) => pluginId === config.model.provider
  ? [{ id: config.model.model, label: config.model.model, efforts: [] }] : [];
io.modelUpstream = modelUpstream({ config, files, fault, release: waitForModelRelease });

let scanned;
function inventory({ url }) {
  if (url.searchParams.get('refresh') === 'true') scanned ??= probeExactPickerModel({ env });
  if (scanned) return exactInventory();
  return Response.json({ ok: false, error: { code: 'unavailable', message: 'Fixture probe failed', retryable: false } }, { status: 503 });
}

async function exactInventory() {
  const models = await scanned;
  return Response.json({ ok: true, value: { launches: [], runtimes: [{
    runtimeId: 'antigravity', name: 'Gemini (Antigravity)', installed: true, authStatus: 'ok', modelsSource: 'live',
    models,
    reasoningOptions: [{ id: 'default', label: 'Default' }], supportsNativeToolAccess: true,
    fullAccessOnly: true, httpBridge: false, transport: 'env-passthrough',
  }] } });
}

const effects = createNodeAgentEffects({ projectRoot: root, stateRoot: state, hostEnvironment: env, ids });
io.agentEffects = { ...effects, async launch({ ...input }) {
  const result = await effects.launch(input);
  if (result.ok) await mark({ name: 'agent-pid', data: result.value.pid });
  return result;
} };
// Preserve fetch's foreign ABI; the inside of the fixture takes named arguments.
/** @type {typeof fetch} */
const controlFetch = (input, init) => controlRequest({ input, init });
io.agentEffects.runtime.fetch = controlFetch;
async function controlRequest({ input, init }) {
  const url = loopback({ address: input instanceof Request ? input.url : String(input) });
  if (url.pathname === '/internal/v1/cli-runtimes' && config.probe) return inventory({ url });
  if (url.pathname === '/internal/v1/runs' && init.method === 'POST' && config.holdAck) {
    const request = JSON.parse(init.body);
    assert.equal(request.runId, request.grant.runId);
    await mark({ name: 'dispatch', data: request.runId });
    await gate({ name: 'release-dispatch', signal: init.signal });
  }
  return fetch(input, init);
}

const result = await bootServer({ env, clock, ids, io, observer: {
  observe({ ...input }) {
    if (!/^server\.agent\.(start|run|event)$/.test(input.operation)) return;
    void appendFile(join(state, 'observer.jsonl'), JSON.stringify(input) + '\n', { mode: 0o600 }).catch(() => { /* Optional diagnostic output must not block the fixture observer. */ return undefined; });
  },
} }, { desktop: processChannel({ process }) });
assert(result.ok, result.ok ? '' : JSON.stringify(result.error));
const stop = () => void result.value.stop({});
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
