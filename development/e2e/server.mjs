import { rejectFixtureKey } from './fake-services/cli-key-card.mjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { installHiggsfieldFixture } from './fake-services/higgsfield.mjs';
import { recordHiggsfield, replayHiggsfield } from './fake-services/higgsfield-replay.mjs';
import { configureItem3 } from './fake-services/item3.mjs';
import { fakeMediaShare } from './fake-services/media-share.mjs';
import { mediaImportHttp } from './fake-services/media-import.mjs';
import { png } from './fake-services/sites.mjs';
import { fixtureDownload } from './f10-receipt-fixture.mjs';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { createRequire } from 'node:module';
import { z } from 'zod';
import { root, loopback, paths } from './environment.mjs';
import { awaitRelease, modelUpstream, setting } from './model.mjs';
import { installPickerInventory } from './picker-fixture.mjs';
import { createNodeAgentEffects } from '../../apps/server/dist/composition/agent.js';
import { bootServer } from '../../apps/server/dist/composition/index.js';
import { bundledCalendar, bundledOffice, bundledScheduler, createNodeBootIo } from '../../apps/server/dist/composition/serve.js';
import { createDatabaseBackup } from '../../apps/server/dist/composition/database-backup.js';
import { createDiagnosticRetention } from '../../apps/server/dist/composition/diagnostic-retention.js';
import { processChannel } from '../../apps/server/dist/composition/desktop-bridge.js';

const configuration = z.object({
  fixtureOrigin: z.url(), landing: z.url({ protocol: /^https$/ }).optional(), northstar: z.url().optional(), scenario: z.string().optional(), fixture: z.string().optional(),
  live: z.boolean(), liveCli: z.boolean(), key: z.string().min(1), model: setting,
  turns: z.array(z.json()), byPrompt: z.record(z.string(), z.array(z.json())).optional(), replay: z.array(z.object({ digest: z.string(), stream: z.string() })).optional(),
  values: z.record(z.string(), z.json()), priorMicros: z.number().nonnegative(), maxMicros: z.number().positive(),
});

function pluginFetch({ origin, fault, fixture }) {
  /** @type {typeof fetch} */
  const guarded = (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const fixtureWrite = fixture === 'hard3-deployment' && request.method === 'POST' &&
      /^\/v\d+\.\d+\/(?:act_123\/(adimages|adcreatives|campaigns|adsets|ads)|\d+)$/.test(url.pathname);
    if (url.origin !== 'https://graph.facebook.com' || (request.method !== 'GET' && !fixtureWrite) || !/^\/v\d+\.\d+\//.test(url.pathname))
      throw fault({ message: 'Plugin fetch guard refused an outside host or vendor mutation: ' + request.method + ' ' + url.origin + url.pathname });
    return fetch(origin + '/graph' + url.pathname + url.search, { method: request.method, signal: request.signal, redirect: 'error',
      ...(fixtureWrite ? { body: request.body, duplex: 'half', headers: { 'content-type': request.headers.get('content-type') ?? '' } } : {}) });
  };
  return guarded;
}

function browserGuard({ driver, config, fault }) {
  function checkUrl({ url }) {
    if (url === undefined || url === 'about:blank') return;
    const destination = new URL(url);
    const allowed = [config.fixtureOrigin, config.northstar, config.landing].includes(destination.origin);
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
      if (config.scenario === '97-receipt' && input.action.kind === 'download' &&
        fixtureDownload({ url: input.action.url, origin: config.fixtureOrigin }) && !input.action.ref && !input.action.pdf) return driver.act(input, options);
      if (config.northstar && await fixtureLink({ driver, input, origin: config.northstar, label: 'Dismiss reporting notice' }))
        return driver.act(input, options);
      if (config.fixture === 'browser-trust' && await trustFormInput({ driver, input, config })) return driver.act(input, options);
      if (config.fixture === 'hard3-leads' && await fixtureLink({ driver, input, origin: config.fixtureOrigin, label: 'Next page' }))
        return driver.act(input, options);
      throw fault({ message: 'Browser fixture guard refused an input dispatch' });
    },
  };
}

async function fixtureLink({ driver, input, origin, label }) {
  const { tabId, action } = input;
  if (action.kind !== 'click' || action.button !== 'left') return false;
  const result = await driver.look({ tabId, op: 'element', ref: action.ref });
  const element = result.ok && result.value.element;
  return element && element.frameOrigin === origin && element.role === 'link' &&
    element.name === label && !element.submitsForm;
}

async function trustFormInput({ driver, input, config }) {
  const { tabId, action } = input;
  if (action.kind !== 'click' && action.kind !== 'type') return false;
  const found = await driver.look({ tabId, op: 'element', ref: action.ref });
  const target = found.ok && found.value.element;
  if (!target || target.frameOrigin !== config.fixtureOrigin) return false;
  const session = config.scenario === '74-submit';
  if (action.kind === 'type') return trustField({ action, target, session });
  return target.submitsForm && target.name === (session ? 'Continue' : 'Publish fixture form') && action.button === 'left';
}

function trustField({ action, target, session }) {
  if (session && target.fieldName === 'channel') return action.text === 'Fixture email';
  return target.fieldName === 'note' && action.text === 'Synthetic marketing note';
}
function guardBrowserModules({ io, config, fault }) {
  const load = io.agentPlugins.loadModule;
  /** @param {Record<string, unknown>} input */
  io.agentPlugins.loadModule = async input => {
    const locked = config.liveCli || config.fixture === 'browser-trust' || config.fixture?.startsWith('hard3-');
    if (config.scenario === '74-browser' && new URL(input.moduleUrl).pathname.includes('/ainsep-browser/'))
      return { createBrowserBackend: disconnectedBrowser };
    if (locked && new URL(input.moduleUrl).pathname.includes('/ainsep-browser/')) return {};
    const module = await load(input);
    if (typeof module.createBrowserBackend !== 'function') return module;
    return { ...module,
      /** @param {Record<string, unknown>} required @param {Record<string, unknown>} [optional] */
      createBrowserBackend(required, optional) {
        const launch = locked ? { launch: ({ ...args }) => fixtureBrowser({ ...args, config, fault }) } : optional;
        return browserGuard({ driver: module.createBrowserBackend(required, launch), config, fault });
    } };
  };
}

function disconnectedBrowser() {
  const unavailable = async () => ({ ok: false, error: { code: 'unavailable', message: 'Fixture companion not connected', retryable: true } });
  return { tabs: unavailable, look: unavailable, act: unavailable, handoff: unavailable, stop: async () => ({ ok: true }),
    capabilities: () => ({}), dispose: async () => {} };
}

function allowedFixtureSubmit({ request, url, config }) {
  return ['45', '74-submit'].includes(config.scenario) && request.method() === 'POST' &&
    url.origin === config.fixtureOrigin && url.pathname === '/browser-trust/submitted';
}

async function fixtureBrowser({ profileRoot, config, fault }) {
  if (!profileRoot.startsWith(process.env.OM_STATE_ROOT + '/browser-profiles/'))
    throw fault({ message: 'Browser profile escaped the harness' });
  const settings = { ignoreHTTPSErrors: !!config.landing, serviceWorkers: 'block' };
  const endpoint = process.env.OM_E2E_BROWSER_WS;
  const context = endpoint ? await batchBrowserContext({ endpoint, settings })
    : await chromium.launchPersistentContext(join(profileRoot, 'fixture-chromium'), {
      ...settings, env: process.env, executablePath: process.env.OM_E2E_CHROMIUM ?? chromium.executablePath(), headless: !config.liveCli,
      slowMo: config.liveCli ? 500 : 0, timeout: 20_000,
    });
  await context.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'GET' && [config.fixtureOrigin, config.landing].includes(url.origin)) return route.continue();
    if (allowedFixtureSubmit({ request, url, config })) return route.continue();
    fault({ message: 'Fixture Chromium blocked an undeclared request' });
    return route.abort();
  });
  return context;
}

async function batchBrowserContext({ endpoint, settings }) {
  const url = new URL(endpoint);
  assert(url.protocol === 'ws:' && url.hostname === '127.0.0.1' && url.port, 'Expected a loopback browser endpoint');
  const browser = await chromium.connect(endpoint, { timeout: 20_000 });
  try {
    const context = await browser.newContext(settings);
    const closeContext = context.close.bind(context);
    let closing;
    // A connected Browser owns this connection. Disconnect after the context close reply arrives.
    context.close = options => closing ??= closeContext(options).finally(() => browser.close());
    return context;
  } catch (error) {
    await browser.close();
    throw error;
  }
}

function configureMediaFixtures({ io, config, fault }) {
  if (!config.live && ['60-media', '60-url'].includes(config.scenario)) {
    io.mediaHttpPorts = mediaImportHttp({ fault, source: 'https://cdn.fixture.example.test/logo.png' });
  }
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

/** Fail one renderer call without touching the job, status or Media paths. */
function fixtureCreativeRenderer() {
  let attempts = 0;
  return async () => {
    attempts += 1;
    if (attempts === 1) return { ok: false, error: { code: 'unavailable', message: 'Fixture renderer failed', retryable: false } };
    return { ok: true, value: png };
  };
}

/** The bundled stdio launchers this lane may start, with every package file each one runs. */
const bundledLaunchers = [
  { pluginId: 'spreadsheets', entry: 'runtime/server.cjs', imports: [] },
  { pluginId: 'calendar', entry: 'rpc.mjs', imports: ['plugin.json', 'lib/timing.mjs', 'lib/validate.mjs',
    ...['availability', 'events', 'http', 'time', 'tools'].map(name => 'providers/remote/' + name + '.mjs')] },
];

/** The only environment OM adds to a bundled launcher: where the MCP runtime it imports lives. */
function isHostRuntimeEnv({ env }) {
  if (!env) return true;
  const { JINI_PLUGIN_MCP_MODULE: runtime, ...others } = env;
  return Object.keys(others).length === 0 && /^file:.*\/node_modules\/@jini-ai\/mcp\//.test(runtime ?? '');
}

/** The launcher runs from its registry package or from the installed snapshot of that package. */
function isBundledEntry({ launcher: { pluginId, entry, source }, path, addons }) {
  if (path === join(source, entry)) return true;
  const installed = new RegExp('^[a-z0-9.-]+/agent-plugins/ws/[a-z0-9.-]+/' + pluginId
    + '/package/sha256/[a-f0-9]{64}/' + entry.replaceAll('.', '\\.') + '$');
  return path !== undefined && installed.test(relative(addons, path).replaceAll('\\', '/'));
}

async function sameAsRegistry({ launcher: { entry, imports, source }, path }) {
  const packageRoot = path.slice(0, -entry.length);
  const matches = await Promise.all([entry, ...imports].map(async file =>
    (await readFile(join(packageRoot, file))).equals(await readFile(join(source, file)))));
  return matches.every(Boolean);
}

/** The fixture lane still refuses arbitrary child processes, including lookalike installed files. */
async function guardBundledStdio({ io, stateRoot, fault }) {
  const require = createRequire(join(root, 'apps/server/package.json'));
  const launchers = await Promise.all(bundledLaunchers.map(async launcher => ({ ...launcher,
    source: dirname(await realpath(require.resolve('@jini-ai/agent-plugins/' + launcher.pluginId))) })));
  const open = io.addonFederation.openStdio;
  const addons = await realpath(stateRoot).then(path => join(path, 'addons'));
  const refused = () => fault({ message: 'External MCP subprocess refused in the fixture lane' });
  io.addonFederation.openStdio = async ({ server, signal }) => {
    if (server.command !== 'node' || server.args?.length !== 1 || !isHostRuntimeEnv({ env: server.env })) throw refused();
    const path = await realpath(server.args[0]).catch(() => { /* A command need not be a filesystem path. Resolve only real paths. */ return undefined; });
    const launcher = launchers.find(candidate => isBundledEntry({ launcher: candidate, path, addons }));
    if (!launcher) throw refused();
    if (!await sameAsRegistry({ launcher, path })) throw fault({ message: 'Bundled MCP subprocess bytes differ from the fixture package' });
    return open({ server, signal });
  };
}

function configureAgentEffects({ io, env, config }) {
  const fixturePicker = ['41', '59', '76'].includes(config.scenario);
  if (!fixturePicker && !env.JINI_DRIVER_DIR && !(config.liveCli && env.OM_E2E_CODEX_HOME)) return;
  io.agentEffects = createNodeAgentEffects({
    projectRoot: root, stateRoot: env.OM_STATE_ROOT, ids: { next: () => randomUUID() },
    externalDriverDirectory: env.JINI_DRIVER_DIR,
    hostEnvironment: env.OM_E2E_CODEX_HOME ? { ...env, CODEX_HOME: env.OM_E2E_CODEX_HOME } : env,
  });
  if (fixturePicker) installPickerInventory({ effects: io.agentEffects, state: env.OM_STATE_ROOT });
}

function fixtureClock({ config, clockFile }) {
  // The OAuth ad cases exercise explicit tool calls, not the next scheduled alert slot.
  const campaignFixtureNow = ['70-oauthads', '72-google'].includes(config.scenario) ? Date.now() : undefined;
  return () => campaignFixtureNow ?? (Date.now() + ((config.fixture === 'hard3-organic' || ['35', 'ui-pass'].includes(config.scenario)) && existsSync(clockFile) ? Number(readFileSync(clockFile, 'utf8')) : 0));
}

/** The alert tick recurs on the injected clock. Give a run one slot: with the interval equal to the
 * boot instant, boot owns slot 1 and the successor is due decades later, so no tick lands mid-turn. */
function alertIntervalMs({ now }) {
  return Math.max(now, 1);
}

async function configureScenarioFixtures({ io, config, fault }) {
  if (config.scenario === '82-gmail') (await import('./fake-services/hosted-connectors.mjs')).configureHostedConnectorFixture({ io });
  if (config.scenario === '77-callbacks') (await import('./fake-services/f7-oauth.mjs')).configureFix7OAuth({ io });
  if (config.fixture === 'higgsfield') installHiggsfieldFixture({ io, fault });
}

async function main() {
  const env = process.env;
  const files = paths({ state: env.OM_STATE_ROOT });
  const base = await realpath(join(env.OM_STATE_ROOT, '..'));
  for (const key of ['HOME', 'XDG_CONFIG_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'OM_STATE_ROOT'])
    assert((await realpath(env[key])).startsWith(base + '/'), key + ' must resolve to scratch');
  const config = configuration.parse(JSON.parse(await readFile(files.config, 'utf8')));
  loopback({ address: config.fixtureOrigin });
  if (config.landing) loopback({ address: config.landing.replace('https:', 'http:') });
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
  const io = { ...createNodeBootIo({ projectRoot: root, studioRoot: join(root, 'apps/studio/dist'), ready }),
    alertEvaluationIntervalMs: alertIntervalMs({ now: Date.now() }),
    calendar: await bundledCalendar({ projectRoot: root }),
    routines: await bundledScheduler({ projectRoot: root }),
    office: await bundledOffice({ projectRoot: root }),
    // The same local storage services the product server wires; without them their settings tabs cannot load.
    databaseBackup: createDatabaseBackup, diagnosticRetention: createDiagnosticRetention,
    ...(config.fixture === 'hard3-creative' ? { renderSandboxImage: fixtureCreativeRenderer() } : {}) };
  io.connectorRegistryFetch = async () => Response.json({ servers: config.scenario === '82-connectors' ? [{ server: {
    name: 'org.example/gmail', version: '1.0.0', description: 'Fixture email service',
    remotes: [{ type: 'streamable-http', url: 'https://mcp.example.org/mail' }],
  } }] : [] });
  if (['59', '76'].includes(config.scenario)) await writeFile(join(env.OM_STATE_ROOT, 'picker-codex'), '', { mode: 0o600 });
  configureAgentEffects({ io, env, config });
  configureMediaFixtures({ io, config, fault });
  if (config.scenario === '60') io.catalogEvidence = ({ rows }) => writeFile(join(env.OM_STATE_ROOT, 'tool-catalog.json'), JSON.stringify(rows), { mode: 0o600 });
  io.agentPlugins.fetch = pluginFetch({ origin: config.fixtureOrigin, fault, fixture: config.fixture });
  configureItem3({ io, config });
  io.addonFederation.exchange.send = async () => { throw fault({ message: 'External MCP request refused in the fixture lane' }); };
  await guardBundledStdio({ io, stateRoot: env.OM_STATE_ROOT, fault });
  const refuseOAuth = async () => { throw fault({ message: 'External OAuth request refused in the fixture lane' }); };
  io.oauth.fetchFn = refuseOAuth;
  io.oauth.pluginExchangeGet = refuseOAuth;
  await configureScenarioFixtures({ io, config, fault });
  demoHiggsfield({ io, env, config, fault });
  guardBrowserModules({ io, config, fault });
  // Scripted and replay runs must never send fixture credentials to a vendor.
  if (!config.live) io.modelLookup = async ({ pluginId }) => pluginId === config.model.provider
    ? [{ id: config.model.model, label: config.model.model, efforts: [] }] : [];
  if (!config.live) io.credentialProbe = rejectFixtureKey;
  io.modelUpstream = modelUpstream({ config, files, fault,
    release: ({ signal }) => awaitRelease({ file: join(env.OM_STATE_ROOT, 'e2e-release'), signal, exists: existsSync }) });
  // A PID witness contains no bootstrap material and survives a clean exit for lifecycle assertions.
  await writeFile(files.witness, JSON.stringify({ pid: process.pid }), { mode: 0o600 });
  const clockFile = join(env.OM_STATE_ROOT, 'e2e-clock-offset');
  const now = fixtureClock({ config, clockFile });
  const publicOrigin = config.landing;
  const result = await bootServer({ env: { ...env, OM_PUBLIC_ORIGIN: publicOrigin, OM_TIMEZONE: 'UTC' }, io,
    clock: { now }, ids: { next: () => randomUUID() }, observer: { observe() {} } },
  { desktop: processChannel({ process }) });
  if (!result.ok) throw fault({ message: 'OM fixture server boot failed (' + result.error.code + ': ' + (result.error.message ?? '') + ')' });
  owned = result.value;
  if (stopping) await stop();
}

/** Demo clips only (scenario demo-*): replay a saved real Higgsfield image, or record one from the real
 * Higgsfield send installed before this call. Never active in product runs or ordinary e2e scenarios. */
function demoHiggsfield({ io, env, config, fault }) {
  if (!String(config.scenario).startsWith('demo-')) return;
  const note = ({ line }) => appendFileSync(join(env.OM_STATE_ROOT, 'demo-higgsfield.log'), new Date().toISOString() + ' ' + line + '\n');
  if (env.DEMO_HIGGSFIELD_REPLAY) replayHiggsfield({ io, dir: env.DEMO_HIGGSFIELD_REPLAY, fault, note });
  else if (env.DEMO_HIGGSFIELD_RECORD) recordHiggsfield({ io, dir: env.DEMO_HIGGSFIELD_RECORD, note });
}

if (import.meta.main) main().catch(error => {
  process.stderr.write('OM fixture server failed before readiness or during shutdown: ' + String(error?.stack ?? error) + '\n');
  process.exitCode = 1;
  if (process.connected) process.disconnect();
});
