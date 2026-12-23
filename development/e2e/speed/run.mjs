// Cloud page speed run: seeded fixture app, tracing on, every main page cold then warm.
// `node development/e2e/speed/run.mjs [--rounds 20] [--out test-results/speed]` after a build.
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { createTraceReader } from '../../../apps/server/dist/observability/reader.js';
import { paths, root, scratch } from '../environment.mjs';
import { seed } from '../seed/index.mjs';
import { config, ownerApi } from '../ui-pass/session.mjs';
import { openBatchWeb } from '../web.mjs';
import { measureOpen, requestLog, warmGo } from './measure.mjs';
import { markdown, report } from './report.mjs';
import { screens } from './screens.mjs';

const Database = createRequire(join(root, 'apps/server/package.json'))('better-sqlite3');
// Lists of 30 or so rows become a few hundred.
const seedTimes = 7;
const warmBudgetMs = 35 * 60_000;
const giveUpAfter = 2;

function traceStore({ path }) {
  let connection;
  return {
    db: () => connection ??= new Database(path, { fileMustExist: true }),
    close: () => connection?.close(),
  };
}

async function open({ batch }) {
  const web = await batch.open();
  await web.page.locator('#studio-sidebar').waitFor({ state: 'attached', timeout: 60_000 });
  return web;
}

/** The sign-in link loads the dashboard: the first open after a restart, with an empty browser cache.
 * The page's own cold open follows with the cache emptied again, on a server that has served one dashboard. */
async function coldOpen({ batch, db, log, target }) {
  await batch.reset();
  let web;
  const first = await measureOpen({ page: log.page, db, log, go: async () => {
    web = await open({ batch });
    // The navigation's own start, so the server's restart time is not counted.
    return web.page.evaluate(() => Math.round(performance.timeOrigin));
  } });
  await web.page.goto('about:blank');
  await emptyCache({ page: web.page });
  const cold = await measureOpen({ page: log.page, db, log, go: async () => {
    const since = Date.now();
    await web.page.goto(web.origin + '/#' + target.hash);
    return since;
  } });
  return { first, cold };
}

async function emptyCache({ page }) {
  const cdp = await page.context().newCDPSession(page);
  try { await cdp.send('Network.clearBrowserCache'); }
  finally { await cdp.detach(); }
}

/** One warm open of one screen; a screen that keeps missing is left alone. */
async function warmOpen({ page, db, log, entry, record }) {
  if (entry.misses >= giveUpAfter) return;
  const sample = await measureOpen({ page, db, log, go: warmGo({ page, hash: entry.target.hash }) });
  entry.misses = sample.usableMs === null ? entry.misses + 1 : 0;
  if (record) entry.warm.push(sample);
}

async function warmRounds({ db, log, entries, rounds }) {
  const page = log.page;
  const until = Date.now() + warmBudgetMs;
  // One unrecorded pass first, so every recorded open is warm.
  for (let round = 0; round <= rounds && Date.now() < until; round++) {
    for (const entry of entries) await warmOpen({ page, db, log, entry, record: round > 0 });
    process.stdout.write('speed: warm round ' + round + ' of ' + rounds + ' done\n');
  }
}

async function measureAll({ isolated, batch, trace, rounds }) {
  const files = paths(isolated);
  const setup = config();
  await writeFile(files.config, JSON.stringify(setup), { mode: 0o600 });
  const web = await open({ batch });
  const { token } = JSON.parse(await readFile(files.owner, 'utf8'));
  const data = await seed({ api: ownerApi({ web, token }), times: seedTimes,
    ctx: { ...isolated, files, origin: web.origin, page: web.page, key: setup.key } });
  process.stdout.write('speed: seeded\n');
  const log = { ...requestLog({ page: web.page }), page: web.page };
  const entries = screens({ ids: data.ids }).map(target => ({ screen: target.screen, target, warm: [], misses: 0 }));
  for (const entry of entries) Object.assign(entry, await coldOpen({ batch, db: trace.db, log, target: entry.target }));
  process.stdout.write('speed: cold opens done\n');
  await warmRounds({ db: trace.db, log, entries, rounds });
  if (!entries.some(entry => entry.cold.usableMs !== null)) throw new Error('No page.open timing was recorded: is tracing on?');
  return { entries, seedGaps: data.cannot };
}

/** The server's own view of the whole run (routes, queries), from the app's timing reader. */
async function serverSide({ path }) {
  const reader = createTraceReader({ open: () => new Database(path, { fileMustExist: true }), now: Date.now });
  try { return (await reader.summary({ window: '24h' })).groups; }
  finally { reader.close(); }
}

const { values } = parseArgs({ options: { rounds: { type: 'string', default: '20' }, out: { type: 'string', default: 'test-results/speed' } } });
const rounds = Number(values.rounds);
const commit = process.env.GITHUB_SHA ?? 'local';
const isolated = await scratch();
const tracePath = join(isolated.base, 'speed-trace.sqlite');
Object.assign(isolated.env, { OM_TRACE_PATH: tracePath, OM_TRACE_CAPTURE: 'metadata', OM_TRACE_SCENARIO: 'speed', OM_TRACE_COMMIT: commit });
const trace = traceStore({ path: tracePath });
let batch;
try {
  batch = await openBatchWeb({ isolated });
  const { entries, seedGaps } = await measureAll({ isolated, batch, trace, rounds });
  const limits = JSON.parse(await readFile(new URL('limits.json', import.meta.url), 'utf8'));
  const completed = Math.max(0, ...entries.map(entry => entry.warm.length));
  const result = report({ measured: entries, limits, meta: { commit, rounds: completed, seedGaps } });
  result.server = await serverSide({ path: tracePath });
  await mkdir(values.out, { recursive: true });
  await writeFile(join(values.out, 'speed.json'), JSON.stringify(result, null, 1));
  const text = markdown({ result });
  await writeFile(join(values.out, 'speed.md'), text);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, text);
  if (limits.mode === 'fail' && result.breaches.length) process.exitCode = 1;
} finally {
  trace.close();
  try { await batch?.close(); } finally { await isolated.remove(); }
}
