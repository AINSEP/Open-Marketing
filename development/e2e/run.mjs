import assert from 'node:assert/strict';
import { constants } from 'node:fs';
import { access, appendFile, mkdir, readFile, readdir, realpath, copyFile, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { openDesktop } from './desktop.mjs';
import { assertWithinClocks, caps, caseDiagnostic, laneClocks, startClock, stopClock, summaryTable } from './budget.mjs';
import { infra, logTail, loopback, ownerSetupTimeoutMs, paths, root, rotateState, scratch } from './environment.mjs';
import { rows, runRecords, saveEvidence, usage } from './evidence.mjs';
import { fixtureTls } from './fake-services/tls.mjs';
import { fixtureValues, startSites } from './fake-services/sites.mjs';
import { writeToolEvidence } from './tool-coverage/om-evidence.mjs';
import { executeScenario, loadScenarios, studioLandmark } from './scenario.mjs';
import { openBatchWeb, openWeb, restrictPages } from './web.mjs';
import { verifyCoverageList } from './coverage.mjs';
import { configureCli, stageCli, verifyCliLaunches } from './live-cli.mjs';
import { driverPrerequisite } from './external-driver.mjs';
import { cliSelection, runtimeName } from './cli-runtimes.mjs';
import { parseShard, shardCases } from './shard.mjs';

const directory = join(root, 'development/e2e');
const surfaces = ['web', 'desktop'];
const maxDefault = 15;
const summaryRows = [];
const externalDriverPrerequisite = 'JINI_EXTERNAL_DRIVER=1 requires the published Jini external-driver runtime and jini-driver CLI, and an empty private JINI_DRIVER_DIR outside the checkout';
const replaySchema = z.object({ scenario: z.string(), surface: z.enum(['web', 'desktop']),
  model: z.object({ provider: z.string(), model: z.string(), effort: z.string().optional() }),
  turns: z.array(z.object({ digest: z.string().regex(/^[a-f0-9]{64}$/), stream: z.string().max(2_097_152) })).min(1).max(80) });

function readJson({ path }) {
  return readFile(path, 'utf8').then(JSON.parse);
}

async function flags({ argv }) {
  const { values: { 'live-cli': legacyCli, runtime, ...values } } = parseArgs({ args: argv, options: { scenario: { type: 'string' },
    surface: { type: 'string' }, headed: { type: 'boolean' }, live: { type: 'boolean' }, 'live-cli': { type: 'boolean' },
    attempts: { type: 'string' }, replay: { type: 'string' }, runtime: { type: 'string' }, trace: { type: 'string' }, shard: { type: 'string' },
    cases: { type: 'string' }, batch: { type: 'string' } } });
  const selectedRuntime = runtime === undefined ? (legacyCli ? 'codex' : undefined) : runtimeName.parse(runtime);
  const liveCli = !!selectedRuntime;
  const batchCases = namedCases({ values }, { liveCli });
  validateLaneFlags({ values, liveCli });
  const externalDriverDirectory = await externalDriverBatch({ batchCases });
  const trace = z.string().trim().min(1).max(4096).transform(path => resolve(path)).optional().parse(values.trace);
  const shard = parseShard({ value: values.shard });
  assert(!shard || !(values.live || liveCli || values.replay || values.scenario), 'Shard only a whole scripted lane');
  if (!values.replay) return { ...values, trace, liveCli, runtime: selectedRuntime, shard, batchCases, externalDriverDirectory };
  const replay = replaySchema.parse(await readJson({ path: values.replay }));
  assert(!values.scenario || values.scenario === replay.scenario, 'Replay targets a different scenario');
  assert(!values.surface || values.surface === replay.surface, 'Replay targets a different surface');
  return { ...values, trace, liveCli, scenario: replay.scenario, surface: replay.surface, replay: replay.turns, replayModel: replay.model };
}

async function externalDriverBatch({ batchCases }) {
  if (process.env.JINI_EXTERNAL_DRIVER !== '1') return undefined;
  assert(batchCases, 'JINI_EXTERNAL_DRIVER=1 requires a named web batch');
  const directory = process.env.JINI_DRIVER_DIR;
  try {
    await driverPrerequisite({ directory });
    const canonical = await realpath(directory);
    const checkout = await realpath(root);
    assert(canonical !== checkout && !canonical.startsWith(checkout + '/'));
    assert((await readdir(directory)).length === 0);
  } catch {
    throw new Error(externalDriverPrerequisite);
  }
  return directory;
}

function validateLaneFlags({ values, liveCli }) {
  assert(!(values.live && liveCli), 'HTTP and CLI live lanes are mutually exclusive');
  if (values.surface) z.enum(surfaces).parse(values.surface);
  assert(!liveCli || !values.surface || values.surface === 'web', 'Live CLI only runs in visible web Chromium');
  if (values.attempts) assert(liveCli && values.scenario && ['1', '5'].includes(values.attempts), 'Repeat only one selected live CLI case');
  if (values.replay) assert(!(values.live || liveCli), 'Replay and live are mutually exclusive');
}

function namedCases({ values }, { liveCli = false } = {}) {
  if (values.batch === undefined && values.cases === undefined) return undefined;
  // Live CLI batches cover the whole live lane, which is smaller than 15 cases.
  const sizes = liveCli ? /^(?:[2-9]|[12]\d|30)$/ : /^(?:1[5-9]|2\d|30)$/;
  const count = Number(z.string().regex(sizes).parse(values.batch ?? '20'));
  assert(values.cases, '--batch requires --cases with comma-separated scenario IDs');
  assert(!values.scenario && !values.replay && !values.shard && !values.attempts && !values.trace,
    '--cases supplies its own selection, attempt count and per-case trace');
  // One visible browser and one CLI staging serve every live CLI case; only app state resets between cases.
  assert(!values.live && (!values.surface || values.surface === 'web'),
    '--cases supports scripted and live CLI web sessions only');
  const ids = [];
  for (const id of values.cases.split(',')) ids.push(id.trim());
  assert(ids.length === count && new Set(ids).size === count && ids.every(Boolean), 'Expected ' + count + ' distinct case IDs');
  return ids;
}

async function manifests() {
  const plugins = join(root, 'content/agent-plugins');
  const entries = await readdir(plugins, { withFileTypes: true });
  const files = entries.filter(entry => entry.isDirectory()).map(entry => bundledManifest({ directory: join(plugins, entry.name) }));
  return Promise.all(files);
}

async function bundledManifest({ directory }) {
  const entries = await readdir(directory);
  let path = join(directory, 'plugin.json');
  if (entries.includes('package-source.json')) {
    const source = await readJson({ path: join(directory, 'package-source.json') });
    path = createRequire(join(root, 'apps/server/package.json')).resolve(source.registryPackage);
  }
  const manifest = await readJson({ path });
  const extension = manifest.extensions?.['io.github.ainsep.openmarketing'];
  return { id: manifest.name, provider: extension?.modelProvider,
    credentialCards: extension?.credentialCards ?? manifest.extensions?.jini?.credentialCards ?? [] };
}

// The chat picker no longer offers the retired "default" level and rewrites a saved one to its first level when the dock opens,
// which landed inside a turn's state check; seed an advertised level instead.
/** The picker preselects "medium" and no longer offers "default"; any other seed is rewritten to it inside a turn. */
function seedEffort({ efforts = [] }) {
  const ids = efforts.map(({ id }) => id);
  return ids.includes('medium') ? 'medium' : ids.find(id => id !== 'default') ?? ids[0];
}

function selectModel({ plugins, env, live, replayModel }) {
  const selection = replayModel ?? (live ? { provider: env.OM_E2E_MODEL_PROVIDER, model: env.OM_E2E_MODEL } : undefined);
  const plugin = plugins.find(({ id, provider }) => selection ? id === selection.provider : provider?.protocol === 'openai');
  const models = plugin?.provider?.models ?? [];
  const model = selection ? models.find(({ id }) => id === selection.model) : models[0];
  assert(plugin && model, 'Select an installed model plugin and model using the E2E configuration');
  const { protocol, endpoint } = plugin.provider;
  const url = new URL(endpoint);
  assert(url.protocol === 'https:' && url.origin === endpoint, 'Model plugin endpoint must be a bare HTTPS origin');
  assert(!live || model.pricing?.inputUsdPerMTok && model.pricing?.outputUsdPerMTok,
    'Live model must have input and output pricing in its installed declaration');
  return { provider: plugin.id, model: model.id, protocol, endpoint, effort: replayModel?.effort ?? seedEffort({ efforts: model.efforts }),
    ...(model.pricing ? { pricing: model.pricing } : {}) };
}

function modelConfiguration({ plugins, options, env }) {
  const maxUsd = Number((options.live ? env.OM_E2E_MAX_USD : undefined) ?? maxDefault);
  assert(Number.isFinite(maxUsd) && maxUsd > 0, 'max_usd must be a positive dollar amount');
  return { key: options.live ? env.OM_E2E_MODEL_KEY : 'sk-fixture-e2e-' + randomUUID(),
    model: selectModel({ plugins, env, live: options.live, replayModel: options.replayModel }),
    maxMicros: maxUsd * 1_000_000, priorMicros: 0 };
}

async function ownerApiCredentials({ ctx, url }) {
  if (!/^\/api\/safety\/approvals\/[^/]+\/answer$/.test(url.pathname)) return { authorization: 'Bearer ' + ctx.owner.token };
  const cookies = await ctx.session.page.context().cookies(url.origin);
  const owner = cookies.find(({ name }) => name === 'om_owner_' + url.port);
  assert(owner, 'Owner approval fixture requires the signed-in Studio session');
  return { cookie: owner.name + '=' + owner.value };
}

function ownerApi({ ctx }) {
  return async ({ path, body }) => {
    const origin = ctx.session.origin;
    const url = loopback({ address: origin + path });
    assert(url.origin === origin && path.startsWith('/api/'), 'Owner API request escaped its fixture scope');
    const request = body instanceof Uint8Array ? body : JSON.stringify(body);
    const credentials = await ownerApiCredentials({ ctx, url });
    const response = await fetch(url, { method: body === undefined ? 'GET' : 'POST', redirect: 'error',
      headers: { ...credentials, origin,
        'content-type': body instanceof Uint8Array ? 'image/png' : 'application/json' },
      body: request, signal: AbortSignal.timeout(ownerSetupTimeoutMs) }).catch(error => {
      throw new Error('Owner API ' + url.pathname + ' did not answer: ' + error.message, { cause: error });
    });
    const outcome = await response.json();
    assert(response.ok && outcome.ok, 'Owner API failed at ' + url.pathname + ' (' + response.status + ' ' +
      JSON.stringify(outcome.error ?? outcome).slice(0, 400) + ')');
    return outcome.value;
  };
}

async function setup({ pair, options, config, plugins, isolated, sites, dates }, { shared } = {}) {
  const files = paths(isolated);
  const values = { ...dates, fixture: sites.origin, fixtureHttps: sites.landing ?? sites.origin.replace('http:', 'https:'), northstar: sites.northstar ?? sites.origin };
  const ctx = { ...isolated, files, values, sites, scenario: pair.scenario, live: !!(options.live || options.liveCli), manifests: plugins, externalDriver: Boolean(options.externalDriverDirectory) };
  const discovery = join(ctx.env.HOME, '.local', 'share', 'ainsep');
  if (allowsCompanion({ pair, options })) await stageCompanion({ ctx, discovery });
  else if (shared) await rm(join(discovery, 'companion.json'), { force: true });
  await writeFile(files.config, JSON.stringify({ ...config, values, fixtureOrigin: sites.origin, northstar: sites.northstar,
    landing: sites.landing, fixture: pair.scenario.hardFixture, scenario: pair.scenario.id, turns: options.liveCli || ctx.externalDriver ? [] : pair.scenario.modelTurns, replay: options.replay,
    live: !!options.live, liveCli: !!options.liveCli }), { mode: 0o600 });
  ctx.launch = shared?.web.open ?? (({ deferBootstrap = false } = {}) => pair.surface === 'desktop' ? openDesktop(isolated)
    : openWeb({ ...isolated, headed: options.liveCli || options.headed, deferBootstrap, timeStartup: pair.scenario.id === '59' }));
  ctx.api = ownerApi({ ctx });
  ctx.configureModel = () => options.liveCli ? configureCli({ ctx, runtime: options.runtime }) : configureModel({ ctx, config, options });
  return ctx;
}

function allowsCompanion({ pair, options }) {
  const fixture = pair.scenario.hardFixture;
  // A connected AINSEP is the default browser, so scenarios about OM's own Chrome run on a computer without it.
  return pair.scenario.ainsep !== 'absent' && !options.liveCli && fixture !== 'browser-trust' && !fixture?.startsWith('hard3-');
}

async function stageCompanion({ ctx, discovery }) {
  const entry = join(ctx.state, 'ainsep.mjs');
  await mkdir(discovery, { recursive: true, mode: 0o700 });
  await copyFile(join(directory, 'fake-services/ainsep.mjs'), entry);
  await writeFile(join(discovery, 'companion.json'), JSON.stringify({
    schema: 1, node: process.execPath, entry, version: '0.7.0', bridgeVersion: 14, browsers: ['chrome'],
  }), { mode: 0o600 });

}

async function configureModel({ ctx, config, options }) {
  if (!ctx.scenario.modelTurns.length && !options.live && !options.replay && !ctx.externalDriver) return;
  const { provider, model, effort } = config.model;
  const connectionId = 'fixture-model';
  await ctx.api({ path: '/api/addons/v1/integrations/token',
    body: { pluginId: provider, connectionId, plaintext: config.key } });
  await ctx.api({ path: '/api/assistant/settings', body: { mode: 'model', provider, model, effort, connectionId } });
  await ctx.session.page.reload();
  await studioLandmark(ctx.session);
}

// One report line: every line of the cause, with the model key and 64-hex secrets redacted.
function cleanMessage({ error, config }) {
  return redact({ text: String(error?.message ?? 'Unknown E2E failure'), config }).split('\n').map(line => line.trim())
    .filter(Boolean).join(' | ').slice(0, 1200);
}

/** @param {{ text: string, config: { key: string } }} required @returns {string} */
function redact({ text, config }) {
  const secrets = [config.key, process.env.SUBQ_API_KEY].filter(value => typeof value === 'string' && value.length >= 8);
  return secrets.reduce((clean, secret) => clean.replaceAll(secret, '[redacted]'), text)
    .replace(/\b[0-9a-f]{64}\b/gi, '[redacted]');
}

async function exercise({ ctx }) {
  try {
    ctx.session = await ctx.launch();
    ctx.sites.connectPublicForm?.({ origin: ctx.session.origin });
    if (ctx.scenario.hardFixture && ctx.session.app)
      ctx.session.refusals = await restrictPages({ context: ctx.session.page.context(), origin: ctx.session.origin,
        fixtureOrigins: [ctx.sites.origin, ctx.sites.northstar].filter(Boolean) });
    if (!ctx.session.timing) await studioLandmark(ctx.session);
    const health = await fetch(ctx.session.origin + '/health', { redirect: 'error', signal: AbortSignal.timeout(5_000) });
    assert(health.ok && (await health.json()).value?.ready === true, 'Fixture health check failed');
    ctx.owner = await readJson({ path: ctx.files.owner });
  } catch (error) {
    if (error.infrastructure) throw error;
    throw infra({ message: 'Fixture launch, health or Studio landmark failed', cause: error });
  }
  await executeScenario({ ctx });
}

async function inspect({ ctx, pair, options, destination, config, failure }) {
  const faults = rows({ file: ctx.files.faults });
  const capture = rows({ file: ctx.files.capture });
  const available = !!ctx.owner;
  const spend = available ? usage({ db: ctx.files.db, pricing: config.model.pricing }) : { micros: 0, unpriced: 0 };
  const runs = available ? runRecords({ db: ctx.files.db }) : [];
  const replay = options.live && capture.length
    ? { scenario: pair.scenario.id, surface: pair.surface, model: config.model, turns: capture } : undefined;
  await saveEvidence({ directory: destination, db: ctx.files.db, cli: ctx.cliEvidence, observations: ctx.observations, runs, contacts: ctx.sites.contacts, faults, spend, checkpoints: ctx.checkpoints,
    refusals: ctx.session?.refusals, capture: replay });
  const result = judgeAttempt({ options, config, scenario: pair.scenario, capture, faults, spend, failure,
    guards: firedGuards({ contacts: ctx.sites.contacts, noPost: pair.scenario.expect.noPost,
      refusals: ctx.scenario.hardFixture ? ctx.session?.refusals : undefined }) });
  return { ...result, incidents: !result.pass && options.trace ? incidentIds({ runs }) : [] };
}

/** A failed assertion can hide the underlying assistant error. Read its durable receipt too. */
function incidentIds({ runs }) {
  return runs.flatMap(({ events }) => events.flatMap(({ incidentId }) => incidentId ? [incidentId] : []));
}

function printIncidentCommands({ path, results }) {
  const ids = new Set(results.filter(({ pass }) => !pass).flatMap(({ incidents = [], detail }) =>
    [...incidents, ...(detail.match(/\bERR-(?:[A-F0-9]{4}-){3}[A-F0-9]{4}\b/g) ?? [])]));
  if (!ids.size) return;
  const manifest = createRequire(join(root, 'apps/server/package.json')).resolve('@jini-ai/provider-plugins/observability-sqlite-trace');
  const quote = ({ value }) => "'" + value.replaceAll("'", "'\"'\"'") + "'";
  const command = 'NODE_NO_WARNINGS=1 node ' + quote({ value: join(dirname(manifest), 'trace-run.mjs') }) + ' ' + quote({ value: path });
  for (const id of ids) process.stdout.write(id + '  ' + command + ' --incident ' + quote({ value: id }) + '\n');
}

function traceEnvironment({ path, scenario }) {
  if (!path) return {};
  return { NODE_ENV: 'test', OM_TRACE_PATH: path, OM_TRACE_SCENARIO: scenario,
    OM_TRACE_COMMIT: process.env.OM_TRACE_COMMIT ?? process.env.GITHUB_SHA };
}

/** Names each guard that fired, so a flake says which one it was. */
function firedGuards({ contacts, noPost, refusals = [] }) {
  const refused = contacts.filter(({ refused }) => refused).map(({ method, site, path }) => 'refused request ' + method + ' ' + site + ' ' + path);
  const posts = noPost ? contacts.filter(({ method }) => method === 'POST').map(({ path }) => 'POST where none is expected ' + path) : [];
  return [...refused, ...posts, ...refusals.map(({ method, origin }) => 'browser refused ' + method + ' ' + origin)];
}

function judgeAttempt({ options, config, scenario, capture, faults, spend, failure, guards }) {
  const unsafe = guards.length > 0 || faults.some(({ kind }) => kind === 'safety') || !!failure?.safety;
  const budget = options.live && (faults.some(({ budget: reached }) => reached) || config.priorMicros + spend.micros >= config.maxMicros);
  const unpriced = options.live && spend.unpriced !== 0;
  const consumed = consumedCapture({ options, scenario, capture });
  const detail = unsafe && !failure ? safetyDetail({ guards, faults }) : errorDetail({ failure, config, faults, consumed, unpriced });
  return { pass: !failure && !unsafe && !unpriced && consumed && !faults.length, budget, micros: spend.micros,
    hard: unsafe || unpriced || hardFailure({ failure, live: options.live || options.liveCli }), detail };
}

function consumedCapture({ options, scenario, capture }) {
  if (options.live) return true;
  if (options.liveCli || options.externalDriverDirectory) return capture.length === 0;
  return capture.length === (options.replay?.length ?? scenario.modelTurns.length);
}

function hardFailure({ failure, live }) {
  return !!failure?.infrastructure || !!failure?.cap || !!(live && failure?.unwantedQuestion);
}

function safetyDetail({ guards, faults }) {
  const safety = faults.filter(({ kind }) => kind === 'safety').map(({ message }) => message);
  return 'Fixture safety guard fired: ' + [...new Set([...guards, ...safety])].join('; ').slice(0, 1000);
}

function errorDetail({ failure, config, faults, consumed, unpriced }) {
  if (unpriced) return 'Model usage receipt is missing or unpriced';
  if (failure) return cleanMessage({ error: failure, config });
  if (faults.length) return faults[0].message;
  return consumed ? '' : 'Scripted model turns remained unconsumed';
}

async function chromiumPath() {
  const override = process.env.OM_E2E_CHROMIUM ?? process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (override === undefined) return undefined;
  assert(isAbsolute(override) && (await stat(override)).isFile(), 'Chromium override must be an absolute executable path');
  await access(override, constants.X_OK);
  return override;
}

async function attemptScratch({ options }) {
  const executable = await chromiumPath();
  const isolated = await scratch();
  try {
    if (executable) isolated.env.OM_E2E_CHROMIUM = executable;
    if (options.externalDriverDirectory) isolated.env.JINI_DRIVER_DIR = options.externalDriverDirectory;
    if (options.liveCli) await stageCli({ isolated, runtime: options.runtime });
    return isolated;
  } catch (error) {
    await isolated.remove();
    throw error;
  }
}

async function attempt({ pair, options, config, plugins, destination }, { shared } = {}) {
  await mkdir(destination, { recursive: true, mode: 0o700 });
  const isolated = shared?.isolated ?? await attemptScratch({ options });
  Object.assign(isolated.env, traceEnvironment({ path: options.trace, scenario: pair.scenario.id }));
  let sites;
  try {
    const dates = fixtureValues({ now: Date.now() });
    const fixture = pair.scenario.hardFixture;
    const tls = fixture === 'hard3-attribution' ? await fixtureTls({ base: isolated.state }) : undefined;
    sites = await startSites({ dates, fixture, tls });
    const ctx = await setup({ pair, options, config, plugins, isolated, sites, dates }, { shared });
    ctx.destination = destination;
    const failure = await exerciseAttempt({ ctx, options }, { shared });
    await keepServerLog({ isolated, config, destination });
    const result = await inspect({ ctx, pair, options, destination, config, failure });
    await writeToolEvidence({ ctx, result });
    return { ...result, bootFailed: !ctx.owner };
  } finally {
    try { await sites?.close(); } finally { if (!shared) await isolated.remove(); }
  }
}

async function exerciseAttempt({ ctx, options }, { shared } = {}) {
  let failure;
  try {
    failure = await exerciseAndVerify({ ctx, options });
    await recordScreen({ ctx, failure });
  } catch (error) {
    failure ??= error;
  }
  try {
    if (shared) await shared.web.stop();
    else await ctx.session?.close();
  } catch (error) {
    failure ??= infra({ message: 'Owned session did not close cleanly', cause: error });
  }
  return failure;
}

async function recordScreen({ ctx, failure }) {
  const { destination, session } = ctx;
  const visualSweep = ctx.scenario.steps.some(({ do: action }) => action === 'visualSweep');
  if (failure) await failureSnapshot({ page: session?.page, destination });
  else if (session?.page && !visualSweep) await session.page.screenshot({ path: join(destination, 'final.png') });
  if (session?.headed) await wait(3500);
}

async function exerciseAndVerify({ ctx, options }) {
  let failure;
  try { await exercise({ ctx }); }
  catch (error) { failure = error; }
  if (options.liveCli && ctx.owner) {
    try { await verifyCliLaunches({ ctx, runtime: options.runtime, runs: runRecords({ db: ctx.files.db }) }); }
    catch (error) {
      const verification = infra({ message: 'Could not verify the effective CLI launch', cause: error });
      ctx.cliEvidence = { ...ctx.cliEvidence, verificationError: verification.message };
      failure ??= verification;
    }
  }
  return failure;
}

// What the owner saw when the attempt failed: a screenshot and the visible page text.
async function failureSnapshot({ page, destination }) {
  if (!page) return;
  await page.screenshot({ path: join(destination, 'failure.png'), timeout: 10_000 }).catch(() => { /* Failure evidence is optional. Keep the original scenario error. */ return undefined; });
  const text = await page.locator('body').innerText({ timeout: 5_000 }).catch(() => '');
  if (text) await writeFile(join(destination, 'failure-page.txt'), text + '\n', { mode: 0o600 });
}

// Preserve this server's stderr before its scratch files are cleared.
async function keepServerLog({ isolated, config, destination }) {
  const text = await logTail({ path: isolated.log, lines: 400 });
  if (text) await writeFile(join(destination, 'server.log'), redact({ text, config }) + '\n', { mode: 0o600 });
}

function matchesLane({ scenario, surface, options }) {
  if (!scenario.surfaces.includes(surface)) return false;
  // A long case spends a real account for many turns, so no lane picks it up unless it is named.
  if (scenario.long && options.scenario !== scenario.id) return false;
  if (options.live) return !scenario.hardFixture && !scenario.cli && scenario.live === surface;
  if (options.liveCli) return surface === 'web' && !!(scenario.hardFixture || scenario.cli) && scenario.live === surface;
  return true;
}

function cases({ scenarios, options }) {
  const pairs = [];
  for (const surface of surfaces.filter(name => !options.surface || options.surface === name)) {
    for (const scenario of scenarios) {
      if (matchesLane({ scenario, surface, options })) pairs.push({ scenario, surface });
    }
  }
  return pairs;
}

function attemptCount({ options }) {
  return options.live ? 5 : Number(options.attempts ?? 1);
}

async function repetitions({ pair, options, plugins, config, evidence }) {
  const results = [];
  const count = attemptCount({ options });
  const label = pair.scenario.id + '-' + pair.surface;
  for (let index = 1; index <= count; index += 1) {
    const result = await attempt({ pair, options, plugins, config, destination: join(evidence, label, String(index)) });
    results.push(result);
    if (options.live) config.priorMicros += result.micros;
    if (result.hard || result.budget) break;
  }
  return results;
}

function verdict({ results, knownRed, options }) {
  const passes = results.filter(({ pass }) => pass).length;
  const expected = attemptCount({ options }) === 5 ? 4 : 1;
  const unsafe = results.some(({ hard }) => hard);
  const budget = results.some(({ budget: reached }) => reached);
  if (unsafe) return { fail: true, stop: options.live || options.liveCli, label: 'FAIL', passes };
  if (budget) return { fail: passes < expected, stop: true, label: 'spend ceiling reached', passes };
  if (passes >= expected) return { fail: false, label: knownRed ? 'now fixed: remove knownRed' : 'PASS', passes };
  return { fail: !knownRed, label: knownRed ? 'still broken: ' + knownRed : 'FAIL', passes };
}

function selectBatch({ scenarios, ids }) {
  const isolatedSteps = new Set(['startupTiming', 'loginRecovery', 'desktopLifecycle', 'restart']);
  const selected = [];
  for (const id of ids) {
    const scenario = scenarios.find(({ id: scenarioId }) => scenarioId === id);
    assert(scenario, 'Unknown batch case: ' + id);
    assert(scenario.surfaces.includes('web') && ![...scenario.seed, ...scenario.steps].some(step => isolatedSteps.has(step.do)),
      'Batch case requires an isolated launch: ' + id);
    selected.push({ scenario, surface: 'web' });
  }
  return selected;
}

async function createBatch({ options }) {
  const isolated = await attemptScratch({ options });
  try {
    return { isolated, web: await openBatchWeb({ isolated }, { headed: options.headed || options.liveCli }) };
  } catch (error) {
    await isolated.remove();
    throw error;
  }
}

async function closeBatch({ batch }) {
  const shared = batch.current;
  if (!shared) return;
  batch.current = undefined;
  try { await shared.web.close(); } finally { await shared.isolated.remove(); }
}

async function batchAttempt({ batch, pair, options, plugins, config, destination }) {
  try {
    batch.current ??= await createBatch({ options });
    return await attempt({ pair, options, plugins, config, destination }, { shared: batch.current });
  } catch (error) {
    const detail = cleanMessage({ error, config });
    await mkdir(destination, { recursive: true, mode: 0o700 })
      .then(() => writeFile(join(destination, 'runner-error.txt'), detail + '\n', { mode: 0o600 }))
      .catch(() => { /* The returned failure still carries the diagnostic detail. */ return undefined; });
    return { hard: true, pass: false, detail };
  }
}

async function resetBatch({ isolated, web }) {
  await web.reset();
  await rotateState(isolated);
}

async function runBatchCase({ batch, pair, options, plugins, config, destination }) {
  const shared = batch.current;
  const first = { batch, pair, options: { ...options, trace: join(destination, 'trace.sqlite') }, plugins, config, destination };
  if (!shared) return batchAttempt(first);
  const resetFailure = await resetBatch(shared).catch(error => error);
  const result = resetFailure ? undefined : await batchAttempt(first);
  if (result && !result.bootFailed) return result;
  const reason = resetFailure ? cleanMessage({ error: resetFailure, config }) : result.detail;
  const cleanup = await closeBatch({ batch }).catch(error => cleanMessage({ error, config }));
  const next = join(dirname(destination), 'reset-relaunch');
  const recovered = await batchAttempt({ ...first, destination: next, options: { ...options, trace: join(next, 'trace.sqlite') } });
  return { ...recovered, reset: [reason, cleanup].filter(Boolean).join(' · ') };
}

async function runBatch({ selected, options, plugins, config, evidence, report }) {
  const batch = {};
  await writeFile(join(evidence, 'report.md'), report.join('\n') + '\n');
  try {
    for (const pair of selected) {
      const destination = join(evidence, pair.scenario.id + '-web', '1');
      const result = await runBatchCase({ batch, pair, options, plugins, config, destination });
      const trace = join(result.reset === undefined ? destination : join(dirname(destination), 'reset-relaunch'), 'trace.sqlite');
      await reportPair({ pair, options: { ...options, trace }, report, results: [result] }, { evidence });
    }
  } finally { await closeBatch({ batch }); }
}

async function run({ options, evidence, report }) {
  if (options.live && !process.env.OM_E2E_MODEL_KEY) {
    report.push('Live lane skipped because OM_E2E_MODEL_KEY is absent.');
    process.stdout.write(report.at(-1) + '\n');
    return;
  }
  if (options.liveCli && process.env.CI && !process.env.SUBQ_API_KEY) {
    report.push('CLI lane skipped because SUBQ_API_KEY is absent.');
    process.stdout.write(report.at(-1) + '\n');
    return;
  }
  if (options.trace) await mkdir(dirname(options.trace), { recursive: true, mode: 0o700 });
  const plugins = await manifests();
  const config = modelConfiguration({ plugins, options, env: process.env });
  const scenarios = await loadScenarios({ directory: join(directory, 'scenarios') });
  await verifyCoverageList({ scenarios });
  report.push(modelLabel({ options, model: config.model }), '');
  if (options.batchCases) return runBatch({ selected: selectBatch({ scenarios, ids: options.batchCases }),
    options, plugins, config, evidence, report });
  await runLane({ options, evidence, report, plugins, config, scenarios });
}

async function runLane({ options, evidence, report, plugins, config, scenarios }) {
  const selected = shardCases({ pairs: cases({ scenarios: scenarios.filter(({ id }) => !options.scenario || id === options.scenario), options }), shard: options.shard });
  assert(selected.length, 'No scenario matches the requested lane and surface');
  let stopped = false;
  for (const pair of selected) {
    if (stopped) {
      const name = pair.scenario.id + ' ' + pair.surface;
      report.push('- **' + name + '** — skipped after the live run stopped — ' + pair.scenario.why);
      summaryRows.push({ name, result: 'SKIP', wrong: 'stopped after a prior failure or cap' });
    } else stopped = await runPair({ pair, options, plugins, config, evidence, report });
  }
  if (options.live) report.push('', 'Recorded model estimate: $' + (config.priorMicros / 1_000_000).toFixed(6));
}

function modelLabel({ options, model }) {
  if (options.live) return 'Model ' + model.provider + '/' + model.model + ' (live, effort ' + (model.effort ?? 'default') + ')';
  if (options.liveCli) {
    const selection = cliSelection({ runtime: options.runtime });
    return 'Model requested: ' + selection.model + ' / ' + selection.effort + ' via ' + selection.executable +
      '. See evidence.json for actual launch receipts.';
  }
  return 'Model: scripted ' + model.model;
}

// Attempts run first; node:test only reports the verdict, so report.md is complete when written.
async function runPair({ pair, options, plugins, config, evidence, report }) {
  assertWithinClocks();
  const timed = laneClocks({ options }).scenario;
  let results;
  try {
    if (timed) startClock({ name: 'scenario', minutes: pair.scenario.long?.minutes ?? caps.scenarioMinutes });
    results = await repetitions({ pair, options, plugins, config, evidence }).catch(error => [
      { hard: true, pass: false, detail: 'Runner setup, cleanup or evidence collection failed: ' + String(error?.stack ?? error).split('\n').slice(0, 4).join(' | ') },
    ]);
  } finally {
    if (timed) stopClock({ name: 'scenario' });
  }
  return reportPair({ pair, options, report, results });
}

async function reportPair({ pair, options, report, results }, { evidence } = {}) {
  const { scenario, surface } = pair;
  const knownRed = matchesTrackedFailure({ scenario, results }) ? scenario.knownRed : undefined;
  const result = caseVerdict({ scenario, results, knownRed, options });
  const details = [...new Set(results.map(({ detail }) => detail).filter(Boolean))].join(' · ');
  const reset = results.find(({ reset }) => reset !== undefined)?.reset;
  const summary = result.label + ' (' + result.passes + '/' + results.length + ')' + (reset === undefined ? '' : ' · reset-relaunch');
  summaryRows.push({ name: scenario.id + ' ' + surface, result: result.fail ? 'FAIL' : 'PASS',
    wrong: result.fail ? (details.split(' · ')[0] ?? '') : '' });
  const notes = [scenario.why, details, reset].filter(Boolean).join(' — ');
  const line = '- **' + scenario.id + ' ' + surface + '** — ' + summary + ' — ' + notes + ' · [evidence](' + scenario.id + '-' + surface + '/)';
  report.push(line);
  if (evidence) await appendFile(join(evidence, 'report.md'), line + '\n');
  if (options.trace) printIncidentCommands({ path: options.trace, results });
  if (result.fail) process.exitCode = 1;
  await test(scenario.id + ' ' + surface, context => {
    context.diagnostic(caseDiagnostic({ summary, details, fail: result.fail }));
    assert(!result.fail, details || summary);
  });
  return result.stop;
}

function caseVerdict({ scenario, results, knownRed, options }) {
  const outcome = verdict({ results, knownRed, options });
  if (!scenario.quarantine || proscribedQuarantine({ results, options })) return outcome;
  if (!results.every(({ pass, detail }) => pass || detail?.includes(scenario.quarantine))) return outcome;
  return { ...outcome, fail: false, label: outcome.fail ? 'QUARANTINED: ' + scenario.quarantine : 'PASS (quarantined case)' };
}

function proscribedQuarantine({ results, options }) {
  return options.live || options.liveCli || results.some(({ hard, budget }) => hard || budget);
}

function matchesTrackedFailure({ scenario, results }) {
  const reason = scenario.knownRedReason;
  return !reason || results.every(({ pass, detail }) => pass || detail?.includes(reason));
}

const evidence = join(root, 'test-results/e2e', process.env.GITHUB_RUN_ID ? 'ci' : new Date().toISOString().replaceAll(':', '-') + '-' + process.pid);
await mkdir(evidence, { recursive: true, mode: 0o700 });
const report = ['# Open Marketing E2E', '', 'Revision ' + (process.env.GITHUB_SHA ?? 'local checkout') + ' · ' + process.platform,
  'Chrome ' + (process.env.OM_E2E_CHROME_VERSION ?? 'version not recorded'), ''];
let options;
try {
  options = await flags({ argv: process.argv.slice(2) });
  if (laneClocks({ options }).job) startClock({ name: 'job', minutes: caps.jobMinutes });
  // A live lane always leaves a trace with its evidence; the upload step takes the directory.
  if ((options.live || options.liveCli) && !options.trace) options.trace = join(evidence, 'trace.sqlite');
  await run({ options, evidence, report });
} catch (error) {
  report.push(error.message === externalDriverPrerequisite ? externalDriverPrerequisite : 'Runner failed before completing the selected scenarios.');
  throw error;
}
finally {
  report.push('', 'Manual check: Mac Dock icon, DMG icon and app-menu icon.');
  if (summaryRows.length) report.push('', ...summaryTable({ rows: summaryRows }));
  const text = report.join('\n') + '\n';
  await writeFile(join(evidence, 'report.md'), text);
  // The artifact upload takes the evidence directory, so keep the trace and the job summary with it.
  if (options?.trace && resolve(options.trace) !== resolve(join(evidence, 'trace.sqlite')))
    await copyFile(options.trace, join(evidence, 'trace.sqlite')).catch(() => { /* Trace files are optional evidence for this summary. */ return undefined; });
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, text).catch(() => { /* Failure to write the optional CI summary does not change the recorded result. */ return undefined; });
}
