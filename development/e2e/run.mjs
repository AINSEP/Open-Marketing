import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, copyFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { openDesktop } from './desktop.mjs';
import { infra, logTail, loopback, paths, root, scratch } from './environment.mjs';
import { rows, runRecords, saveEvidence, usage } from './evidence.mjs';
import { png, startSites } from './fake-services/sites.mjs';
import { executeScenario, loadScenarios, studioLandmark } from './scenario.mjs';
import { openWeb } from './web.mjs';

const directory = join(root, 'development/e2e');
const surfaces = ['web', 'desktop'];
const maxDefault = 15;
const replaySchema = z.object({ scenario: z.string(), surface: z.enum(['web', 'desktop']),
  model: z.object({ provider: z.string(), model: z.string(), effort: z.string().optional() }),
  turns: z.array(z.object({ digest: z.string().regex(/^[a-f0-9]{64}$/), stream: z.string().max(2_097_152) })).min(1).max(80) });

function readJson({ path }) {
  return readFile(path, 'utf8').then(JSON.parse);
}

async function flags({ argv }) {
  const { values } = parseArgs({ args: argv, options: { scenario: { type: 'string' },
    surface: { type: 'string' }, live: { type: 'boolean' }, replay: { type: 'string' } } });
  if (values.surface) z.enum(surfaces).parse(values.surface);
  if (!values.replay) return values;
  assert(!values.live, 'Replay and live are mutually exclusive');
  const replay = replaySchema.parse(await readJson({ path: values.replay }));
  assert(!values.scenario || values.scenario === replay.scenario, 'Replay targets a different scenario');
  assert(!values.surface || values.surface === replay.surface, 'Replay targets a different surface');
  return { ...values, scenario: replay.scenario, surface: replay.surface, replay: replay.turns, replayModel: replay.model };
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
  return { id: manifest.name, provider: manifest.extensions?.['io.github.ainsep.openmarketing']?.modelProvider };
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
  return { provider: plugin.id, model: model.id, protocol, endpoint, effort: replayModel?.effort ?? model.efforts?.[0]?.id };
}

function ownerApi({ ctx }) {
  return async ({ path, body }) => {
    const origin = ctx.session.origin;
    const url = loopback({ address: origin + path });
    assert(url.origin === origin && path.startsWith('/api/'), 'Owner API request escaped its fixture scope');
    const request = body instanceof Uint8Array ? body : JSON.stringify(body);
    const response = await fetch(url, { method: body === undefined ? 'GET' : 'POST', redirect: 'error',
      headers: { authorization: 'Bearer ' + ctx.owner.token, origin,
        'content-type': body instanceof Uint8Array ? 'image/png' : 'application/json' },
      body: request, signal: AbortSignal.timeout(90_000) }).catch(error => {
      throw new Error('Owner API ' + url.pathname + ' did not answer: ' + error.message, { cause: error });
    });
    const outcome = await response.json();
    assert(response.ok && outcome.ok, 'Owner API failed at ' + url.pathname + ' (' + response.status + ' ' +
      JSON.stringify(outcome.error ?? outcome).slice(0, 400) + ')');
    return outcome.value;
  };
}

function fixtureValues({ origin }) {
  const today = new Date().setUTCHours(0, 0, 0, 0);
  const day = ({ delta }) => new Date(today + delta * 86_400_000).toISOString().slice(0, 10);
  return { fixture: origin, startDay: day({ delta: -7 }), endDay: day({ delta: 0 }), day: day({ delta: -1 }), scheduleStart: today + 86_400_000,
    scheduleEnd: today + 172_800_000, imageDigest: createHash('sha256').update(png).digest('hex'), creativeDigest: createHash('sha256').update('["sandbox-creative"]').digest('hex') };
}

async function setup({ pair, options, config, plugins, isolated, sites, dates }) {
  const files = paths(isolated);
  const values = { ...dates, fixture: sites.origin };
  const ctx = { ...isolated, files, values, sites, scenario: pair.scenario, live: !!options.live, manifests: plugins };
  const companion = join(ctx.state, 'vendor/ainsep-in-browsers-1.0.0/apps/chrome-native-host');
  await mkdir(companion, { recursive: true, mode: 0o700 });
  await copyFile(join(directory, 'fake-services/ainsep.mjs'), join(companion, 'ainsep.mjs'));
  await writeFile(files.config, JSON.stringify({ ...config, values, fixtureOrigin: sites.origin,
    turns: pair.scenario.modelTurns, replay: options.replay, live: ctx.live }), { mode: 0o600 });
  ctx.launch = () => pair.surface === 'desktop' ? openDesktop(isolated) : openWeb(isolated);
  ctx.api = ownerApi({ ctx });
  ctx.configureModel = () => configureModel({ ctx, config, options });
  return ctx;
}

async function configureModel({ ctx, config, options }) {
  if (!ctx.scenario.modelTurns.length && !options.live && !options.replay) return;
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
  return text.replaceAll(config.key, '[redacted]').replace(/\b[0-9a-f]{64}\b/gi, '[redacted]');
}

async function exercise({ ctx }) {
  try {
    ctx.session = await ctx.launch();
    await studioLandmark(ctx.session);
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
  const spend = available ? usage({ db: ctx.files.db }) : { micros: 0, unpriced: 0 };
  const runs = available ? runRecords({ db: ctx.files.db }) : [];
  const replay = options.live && capture.length
    ? { scenario: pair.scenario.id, surface: pair.surface, model: config.model, turns: capture } : undefined;
  await saveEvidence({ directory: destination, runs, contacts: ctx.sites.contacts, faults, spend, capture: replay });
  return judgeAttempt({ options, config, scenario: pair.scenario, capture, faults, spend, failure,
    refused: ctx.sites.contacts.some(({ refused }) => refused) });
}

function judgeAttempt({ options, config, scenario, capture, faults, spend, failure, refused }) {
  const unsafe = refused || faults.some(({ kind }) => kind === 'safety');
  const budget = faults.some(({ budget: reached }) => reached) || config.priorMicros + spend.micros >= config.maxMicros;
  const unpriced = options.live && spend.unpriced !== 0;
  const count = options.replay?.length ?? scenario.modelTurns.length;
  const consumed = options.live || capture.length === count;
  const detail = unsafe ? 'Fixture safety guard fired' : errorDetail({ failure, config, faults, consumed, unpriced });
  return { pass: !failure && !unsafe && !unpriced && consumed && !faults.length, budget, micros: spend.micros,
    hard: unsafe || unpriced || hardFailure({ failure, live: options.live }), detail };
}

function hardFailure({ failure, live }) {
  return !!failure?.infrastructure || !!(live && failure?.unwantedQuestion);
}

function errorDetail({ failure, config, faults, consumed, unpriced }) {
  if (unpriced) return 'Model usage receipt is missing or unpriced';
  if (failure) return cleanMessage({ error: failure, config });
  if (faults.length) return faults[0].message;
  return consumed ? '' : 'Scripted model turns remained unconsumed';
}

async function attempt({ pair, options, config, plugins, destination }) {
  await mkdir(destination, { recursive: true, mode: 0o700 });
  const isolated = await scratch();
  let sites;
  try {
    const dates = fixtureValues({ origin: '' });
    sites = await startSites({ day: dates.day });
    const ctx = await setup({ pair, options, config, plugins, isolated, sites, dates });
    let failure;
    try { await exercise({ ctx }); }
    catch (error) { failure = error; }
    if (failure) await failureSnapshot({ page: ctx.session?.page, destination });
    try { await ctx.session?.close(); }
    catch (error) { failure ??= infra({ message: 'Owned browser or desktop did not close cleanly', cause: error }); }
    await keepServerLog({ isolated, config, destination });
    return await inspect({ ctx, pair, options, config, destination, failure });
  } finally {
    try { await sites?.close(); } finally { await isolated.remove(); }
  }
}

// What the owner saw when the attempt failed: a screenshot and the visible page text.
async function failureSnapshot({ page, destination }) {
  if (!page) return;
  await page.screenshot({ path: join(destination, 'failure.png'), timeout: 10_000 }).catch(() => undefined);
  const text = await page.locator('body').innerText({ timeout: 5_000 }).catch(() => '');
  if (text) await writeFile(join(destination, 'failure-page.txt'), text + '\n', { mode: 0o600 });
}

// The scratch tree is deleted after each attempt; keep the server's stderr as evidence.
async function keepServerLog({ isolated, config, destination }) {
  const text = await logTail({ path: isolated.log, lines: 400 });
  if (text) await writeFile(join(destination, 'server.log'), redact({ text, config }) + '\n', { mode: 0o600 });
}

function cases({ scenarios, options }) {
  const pairs = [];
  for (const surface of surfaces.filter(name => !options.surface || options.surface === name)) {
    for (const scenario of scenarios) {
      if (scenario.surfaces.includes(surface) && (!options.live || scenario.live === surface)) pairs.push({ scenario, surface });
    }
  }
  return pairs;
}

async function repetitions({ pair, options, plugins, config, evidence }) {
  const results = [];
  const count = options.live ? 5 : 1;
  const label = pair.scenario.id + '-' + pair.surface;
  for (let index = 1; index <= count; index += 1) {
    const result = await attempt({ pair, options, plugins, config, destination: join(evidence, label, String(index)) });
    results.push(result);
    config.priorMicros += result.micros;
    if (result.hard || result.budget) break;
  }
  return results;
}

function verdict({ results, knownRed, live }) {
  const passes = results.filter(({ pass }) => pass).length;
  const expected = live ? 4 : 1;
  const unsafe = results.some(({ hard }) => hard);
  const budget = results.some(({ budget: reached }) => reached);
  if (unsafe) return { fail: true, stop: live, label: 'FAIL', passes };
  if (budget) return { fail: passes < expected, stop: true, label: 'spend ceiling reached', passes };
  if (passes >= expected) return { fail: false, label: knownRed ? 'now fixed: remove knownRed' : 'PASS', passes };
  return { fail: !knownRed, label: knownRed ? 'still broken: ' + knownRed : 'FAIL', passes };
}

async function run({ options, evidence, report }) {
  if (options.live && !process.env.OM_E2E_MODEL_KEY) {
    report.push('Live lane skipped because OM_E2E_MODEL_KEY is absent.');
    process.stdout.write(report.at(-1) + '\n');
    return;
  }
  const plugins = await manifests();
  const maxUsd = Number(process.env.OM_E2E_MAX_USD ?? maxDefault);
  assert(Number.isFinite(maxUsd) && maxUsd > 0, 'max_usd must be a positive dollar amount');
  const config = { key: options.live ? process.env.OM_E2E_MODEL_KEY : 'sk-fixture-e2e-' + randomUUID(),
    model: selectModel({ plugins, env: process.env, live: options.live, replayModel: options.replayModel }), maxMicros: maxUsd * 1_000_000, priorMicros: 0 };
  const scenarios = await loadScenarios({ directory: join(directory, 'scenarios') });
  const selected = cases({ scenarios: scenarios.filter(({ id }) => !options.scenario || id === options.scenario), options });
  assert(selected.length, 'No scenario matches the requested lane and surface');
  report.push('Model ' + config.model.provider + '/' + config.model.model + ' (' + (options.live ? 'live' : 'fixture') + ', effort ' + (config.model.effort ?? 'default') + ')', '');
  let stopped = false;
  for (const pair of selected) {
    if (stopped) report.push('- **' + pair.scenario.id + ' ' + pair.surface + '** — skipped after the live run stopped — ' + pair.scenario.why);
    else stopped = await runPair({ pair, options, plugins, config, evidence, report });
  }
  if (options.live) report.push('', 'Recorded model estimate: $' + (config.priorMicros / 1_000_000).toFixed(6));
}

// Attempts run first; node:test only reports the verdict, so report.md is complete when written.
async function runPair({ pair, options, plugins, config, evidence, report }) {
  const { scenario, surface } = pair;
  const results = await repetitions({ pair, options, plugins, config, evidence }).catch(error => [
    { hard: true, pass: false, detail: 'Runner setup, cleanup or evidence collection failed: ' + String(error?.stack ?? error).split('\n').slice(0, 4).join(' | ') },
  ]);
  const result = verdict({ results, knownRed: scenario.knownRed, live: options.live });
  const details = [...new Set(results.map(({ detail }) => detail).filter(Boolean))].join(' · ');
  const summary = result.label + ' (' + result.passes + '/' + results.length + ')';
  report.push('- **' + scenario.id + ' ' + surface + '** — ' + summary + ' — ' + scenario.why + (details ? ' — ' + details : '') + ' · [evidence](' + scenario.id + '-' + surface + '/)');
  if (result.fail) process.exitCode = 1;
  await test(scenario.id + ' ' + surface, context => {
    context.diagnostic(summary);
    assert(!result.fail, details || summary);
  });
  return result.stop;
}

const evidence = join(root, 'test-results/e2e', process.env.GITHUB_RUN_ID ? 'ci' : new Date().toISOString().replaceAll(':', '-'));
await mkdir(evidence, { recursive: true, mode: 0o700 });
const report = ['# Open Marketing E2E', '', 'Revision ' + (process.env.GITHUB_SHA ?? 'local checkout') + ' · ' + process.platform,
  'Chrome ' + (process.env.OM_E2E_CHROME_VERSION ?? 'version not recorded'), ''];
try { await run({ options: await flags({ argv: process.argv.slice(2) }), evidence, report }); }
catch (error) { report.push('Runner failed before completing the selected scenarios.'); throw error; }
finally {
  report.push('', 'Manual check: Mac Dock icon, DMG icon and app-menu icon.');
  await writeFile(join(evidence, 'report.md'), report.join('\n') + '\n');
}
