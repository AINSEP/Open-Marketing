import assert from 'node:assert/strict';
import { fakeMediaShare } from './fake-services/media-share.mjs';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync } from 'node:fs';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { root, loopback, paths } from './environment.mjs';
import { awaitRelease, modelUpstream, setting } from './model.mjs';
import { bootServer } from '../../apps/server/dist/composition/index.js';
import { createNodeBootIo } from '../../apps/server/dist/composition/serve.js';
import { processChannel } from '../../apps/server/dist/composition/desktop-bridge.js';

const configuration = z.object({
  fixtureOrigin: z.url(), northstar: z.url().optional(), scenario: z.string().optional(),
  live: z.boolean(), liveCli: z.boolean(), key: z.string().min(1), model: setting,
  turns: z.array(z.json()), replay: z.array(z.object({ digest: z.string(), stream: z.string() })).optional(),
  values: z.record(z.string(), z.json()), priorMicros: z.number().nonnegative(), maxMicros: z.number().positive(),
});

function pluginFetch({ origin, fault }) {
  /** @type {typeof fetch} */
  const guarded = (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin !== 'https://graph.facebook.com' || request.method !== 'GET' || !/^\/v\d+\.\d+\//.test(url.pathname))
      throw fault({ message: 'Plugin fetch guard refused an outside host or vendor mutation' });
    return fetch(origin + '/graph' + url.pathname + url.search, { signal: request.signal, redirect: 'error' });
  };
  return guarded;
}

function browserGuard({ driver, config, fault }) {
  function checkUrl({ url }) {
    if (url === undefined || url === 'about:blank') return;
    const destination = new URL(url);
    const allowed = [config.fixtureOrigin, config.northstar].includes(destination.origin);
    if (!allowed || destination.username || destination.password)
      throw fault({ message: 'Browser fixture guard refused an outside destination' });
    if (config.northstar && (destination.pathname !== '/reports' ||
      !['', '?page=2', '?popup=dismissed'].includes(destination.search)))
      throw fault({ message: 'Analytics fixture guard refused an undeclared destination' });
  }
  return { ...driver,
    /** @param {{ url?: string }} input @param {Record<string, unknown>} [options] */
    tabs(input, options) {
      checkUrl({ url: input.url });
      return driver.tabs(input, options);
    },
    /** @param {Record<string, any>} input @param {Record<string, unknown>} [options] */
    async act(input, options) {
      if (config.northstar && await analyticsDismiss({ driver, input, origin: config.northstar }))
        return driver.act(input, options);
      throw fault({ message: 'Browser fixture guard refused an input dispatch' });
    },
  };
}

async function analyticsDismiss({ driver, input, origin }) {
  const { tabId, action } = input;
  if (action.kind !== 'click' || action.button !== 'left') return false;
  const result = await driver.look({ tabId, op: 'element', ref: action.ref });
  const element = result.ok && result.value.element;
  return element && element.frameOrigin === origin && element.role === 'link' &&
    element.name === 'Dismiss reporting notice' && !element.submitsForm;
}

function guardBrowserModules({ io, config, fault }) {
  const load = io.agentPlugins.loadModule;
  /** @param {Record<string, unknown>} input */
  io.agentPlugins.loadModule = async input => {
    const module = await load(input);
    if (typeof module.createBrowserBackend !== 'function') return module;
    return { ...module,
      /** @param {Record<string, unknown>} required @param {Record<string, unknown>} [optional] */
      createBrowserBackend(required, optional) {
        return browserGuard({ driver: module.createBrowserBackend(required, optional), config, fault });
    } };
  };
}

function guardMediaSharePlugins({ io, config, fault }) {
  const load = io.mediaSharePlugins;
  const refuse = async () => { throw fault({ message: 'External media sharing refused in the fixture lane' }); };
  io.mediaSharePlugins = async ({ env }) => {
    const plugins = await load({ env });
    if (config.scenario === '17') return { ...fakeMediaShare(), oauth: plugins.oauth };
    return { ...plugins, providers: plugins.providers.map(({ ...provider }) => ({
      ...provider, upload: refuse, publish: refuse, revoke: refuse,
    })) };
  };
}

async function main() {
  const env = process.env;
  const files = paths({ state: env.OM_STATE_ROOT });
  const base = await realpath(join(env.OM_STATE_ROOT, '..'));
  for (const key of ['HOME', 'XDG_CONFIG_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'OM_STATE_ROOT'])
    assert((await realpath(env[key])).startsWith(base + '/'), key + ' must resolve to scratch');
  const config = configuration.parse(JSON.parse(await readFile(files.config, 'utf8')));
  loopback({ address: config.fixtureOrigin });
  if (config.northstar) loopback({ address: config.northstar });
  const fault = ({ message, budget = false, kind = 'safety' }) => {
    appendFileSync(files.faults, JSON.stringify({ message, budget, kind }) + '\n', { mode: 0o600 });
    return new Error(message);
  };
  let owned;
  let stopping = false;
  async function stop() {
    stopping = true;
    if (owned && !(await owned.stop({})).ok) process.exitCode = 1;
  }
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  const ready = ({ studioUrl }) => {
    if (stopping) throw new Error('Fixture startup cancelled');
    loopback({ address: studioUrl, port: Number(env.OM_PORT) });
    process.stdout.write('OM_READY ' + JSON.stringify({ studioUrl }) + '\n');
  };
  const io = createNodeBootIo({ projectRoot: root, studioRoot: join(root, 'apps/studio/dist'), ready });
  guardMediaSharePlugins({ io, config, fault });
  io.agentPlugins.fetch = pluginFetch({ origin: config.fixtureOrigin, fault });
  io.addonFederation.exchange.send = async () => { throw fault({ message: 'External MCP request refused in the fixture lane' }); };
  io.addonFederation.openStdio = async () => { throw fault({ message: 'External MCP subprocess refused in the fixture lane' }); };
  const refuseOAuth = async () => { throw fault({ message: 'External OAuth request refused in the fixture lane' }); };
  io.oauth.fetchFn = refuseOAuth;
  io.oauth.pluginExchangeGet = refuseOAuth;
  guardBrowserModules({ io, config, fault });
  io.modelUpstream = modelUpstream({ config, files, fault,
    release: ({ signal }) => awaitRelease({ file: join(env.OM_STATE_ROOT, 'e2e-release'), signal, exists: existsSync }) });
  // A PID witness contains no bootstrap material and survives a clean exit for lifecycle assertions.
  await writeFile(files.witness, JSON.stringify({ pid: process.pid }), { mode: 0o600 });
  const result = await bootServer({ env: { ...env, OM_TIMEZONE: 'UTC' }, io,
    clock: { now: () => Date.now() }, ids: { next: () => randomUUID() }, observer: { observe() {} } },
  { desktop: processChannel({ process }) });
  if (!result.ok) throw fault({ message: 'OM fixture server boot failed (' + result.error.code + ': ' + (result.error.message ?? '') + ')' });
  owned = result.value;
  if (stopping) await stop();
}

if (import.meta.main) main().catch(error => {
  process.stderr.write('OM fixture server failed before readiness or during shutdown: ' + String(error?.stack ?? error) + '\n');
  process.exitCode = 1;
  if (process.connected) process.disconnect();
});
