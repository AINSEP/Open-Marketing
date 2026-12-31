import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { openChat } from '../../chat.mjs';
import { openDesktop } from '../../desktop.mjs';
import { exactModel } from '../../../../apps/agent/tests/support/f9-picker-probe.mjs';
import { replySelector } from '../../demo-witness.mjs';
import { logTail, paths, root, scratch, until } from '../../environment.mjs';
import { query, rows, runRecords } from '../../evidence.mjs';
import { studioLandmark } from '../../scenario.mjs';
import { openWeb } from '../../web.mjs';

const cold = JSON.parse(await readFile(new URL('../../scenarios/f9-cold-content.json', import.meta.url), 'utf8'));
const draft = '[data-agent-label="Message draft"]';
const surface = process.env.OM_FIX9_SURFACE ?? 'web';
const model = { provider: 'openai', model: 'gpt-5.2', effort: 'default', protocol: 'openai', endpoint: 'https://api.openai.com' };
const noProgress = 'No new progress yet. You can wait or stop this response. Check Activity before trying again.';
const unavailable = 'This run stopped before it finished. Anything it already started may still have gone through, so check Activity before you send a message to try again.';

function runRecordsSafe({ db }) {
  try {
    return runRecords({ db }).map(({ status, text, calls, events }) => ({
      status, text, calls: calls.map(({ name, result }) => [name, result?.status, result?.error?.code]),
      last: events.slice(-2).map(({ kind, payload }) => [kind, payload?.code]),
    }));
  } catch { /* Diagnostic history may be unavailable during fixture startup. */ return []; }
}

async function startFixture({ t, prompt = '', turns = [], holdAck = false, probe = false, stall = false }) {
  const isolated = await scratch();
  const files = paths(isolated);
  const mark = ({ name, data = '' }) => writeFile(join(isolated.state, name), data, { mode: 0o600 });
  const key = 'sk-fixture-e2e-' + randomUUID();
  await mark({ name: 'e2e-config.json', data: JSON.stringify({ live: false, liveCli: false, key, model,
    fixtureOrigin: 'http://127.0.0.1:1', values: {}, priorMicros: 0, maxMicros: 15_000_000, turns, holdAck, probe, stall }) });
  await mark({ name: 'e2e-values.json', data: JSON.stringify({ prompt }) });
  isolated.env.OM_SERVER_ENTRY = join(root, 'development/e2e/fix9/fixtures/fixture.mjs');
  if (process.env.OM_FIX9_STUDIO_ROOT) isolated.env.OM_FIX9_STUDIO_ROOT = process.env.OM_FIX9_STUDIO_ROOT;
  let ui;
  t.after(async () => {
    t.diagnostic(JSON.stringify({
      runs: runRecordsSafe({ db: files.db }),
      modelRequests: rows({ file: files.capture }).length,
      fault: await logTail({ path: isolated.log, lines: 6 }),
    }));
    try { await ui?.close(); } finally { await isolated.remove(); }
  });
  ui = surface === 'desktop' ? await openDesktop(isolated) : await openWeb({ ...isolated, headed: process.env.OM_FIX9_HEADED === '1' });
  try { await studioLandmark(ui); }
  catch (error) { throw new Error('Studio did not reach its Features navigation (' + await ui.page.title() + ')', { cause: error }); }
  const { token } = JSON.parse(await readFile(files.owner, 'utf8'));
  async function api({ path, body }) {
    const response = await fetch(ui.origin + path, { method: body === undefined ? 'GET' : 'POST', redirect: 'error',
      headers: { authorization: 'Bearer ' + token, origin: ui.origin, 'content-type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
    const outcome = await response.json();
    assert(response.ok && outcome.ok, path + ' failed: ' + JSON.stringify(outcome.error));
    return outcome.value;
  }
  if (turns.length) {
    await api({ path: '/api/addons/v1/integrations/token', body: { pluginId: model.provider, connectionId: 'fixture-model', plaintext: key } });
    await api({ path: '/api/assistant/settings', body: { mode: 'model', provider: model.provider, model: model.model, effort: model.effort, connectionId: 'fixture-model' } });
    await ui.page.reload();
  }
  await openChat(ui);
  ui.page.setDefaultTimeout(8_000);
  const requests = [];
  /** @type {import('playwright-core').Page} */
  const page = ui.page;
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/runs') requests.push(request);
  });
  return { ...ui, api, files, mark, requests, read: ({ name }) => readFile(join(isolated.state, name), 'utf8'),
    records: () => runRecords({ db: files.db }),
    submit: async () => { await ui.page.locator(draft).fill(prompt); await ui.page.getByRole('button', { name: 'Send', exact: true }).click(); } };
}

test('SC16 cold durable receipt survives the 15-second client abort, reload and reattach', { timeout: 180_000 }, async t => {
  const { text: prompt, reply } = cold.steps[0];
  const f = await startFixture({ t, prompt, turns: cold.modelTurns, holdAck: true });
  await f.page.clock.install();
  let original;
  await f.page.route('**/api/runs', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch({ timeout: 8_000 });
    original = (await response.json()).value?.runId;
    // Hold the browser response until the actual Studio abort fires, without holding the server.
  });
  await f.submit();
  const pending = await until({ label: 'quick run receipt while the agent acknowledgement is held', check: async () => {
    const dispatch = await f.read({ name: 'dispatch' }).catch(() => { /* The dispatch marker can be absent while the fixture is stopped. */ return undefined; });
    return original && original === dispatch && f.records().find(row => row.id === dispatch && row.status === 'running');
  } });
  assert.equal(rows({ file: f.files.capture }).length, 0);
  /** @type {import('playwright-core').Page} */
  const page = f.page;
  const observed = page.waitForRequest(request => new URL(request.url()).pathname === '/api/runs/' + pending.id + '/events');
  await f.page.clock.fastForward(15_100);
  await observed;
  await f.mark({ name: 'release-dispatch' });
  await f.page.locator(replySelector).last().filter({ hasText: 'Morgan Vale' }).waitFor();
  await f.page.reload();
  await openChat(f);
  await f.page.locator(replySelector).last().filter({ hasText: 'Morgan Vale' }).waitFor();
  await f.mark({ name: 'release-model' });
  await f.page.locator(replySelector).last().filter({ hasText: reply }).waitFor();
  const [saved] = await until({ label: 'single completed cold run', check: () => {
    const runs = f.records();
    return runs.length === 1 && runs[0].status === 'completed' && runs;
  } });
  assert.equal(saved.id, pending.id);
  assert.equal(f.requests.length, 1);
  assert.equal(saved.calls.filter(({ name, result }) => name === 'om_leads_add' && result?.status === 'completed').length, 1);
  assertSingleLeadEffect(f);
});

function assertSingleLeadEffect({ files }) {
  assert.equal(query({ db: files.db, sql: `SELECT COUNT(*) n FROM server_tool_operations
    WHERE json_extract(payload,'$.call.name')='om_leads_add' AND status='completed'` })[0].n, 1);
}

const lead = cold.modelTurns[0].calls[0];
const checks = Array.from({ length: 3 }, (_, i) => ({
  name: 'execute_readonly_delegated_tool', input: { toolId: 'om_leads_list', input: { query: { page: { limit: 10 } } } },
}));

/** A follow-up poll's cursor proves Studio consumed the preceding validated event page.
 * @param {{ page: import('playwright-core').Page }} required
 */
function observeRunCursor({ page }) {
  const observed = new Map();
  page.on('request', request => noteCursor({ request, observed }));
  return observed;
}

function noteCursor({ request, observed }) {
  const url = new URL(request.url());
  const runId = /^\/api\/runs\/([^/]+)\/events$/.exec(url.pathname)?.[1];
  if (runId) observed.set(runId, Number(url.searchParams.get('after')));
}

test('05G-shaped silence after four completed calls offers recovery and then shows durable interruption', { timeout: 240_000 }, async t => {
  const f = await startFixture({ t, stall: true, prompt: cold.steps[0].text, turns: [
    { calls: [lead, ...checks] }, { after: 'om_leads_list', text: [''], hold: true },
  ] });
  const observed = observeRunCursor(f);
  await f.submit();
  const run = await until({ label: 'four completed calls and a silent next provider response', check: () => {
    const [record] = f.records();
    return record?.calls.filter(({ result }) => result?.status === 'completed').length === 4 && rows({ file: f.files.capture }).length === 2 && record;
  } });
  assert.equal(run.status, 'running');
  await until({ label: 'Studio to observe the last tool event',
    check: () => observed.get(run.id) >= run.events.at(-1).sequence });
  await f.page.getByText(noProgress, { exact: true }).waitFor({ timeout: 75_000 });
  assert.equal(f.records()[0].status, 'running', 'Silence does not prove a model failure');
  await f.page.getByRole('button', { name: /Stop run/i }).waitFor();
  // Lose only the process owned by this fixture. No owner device or signed-in CLI is involved.
  process.kill(Number(await f.read({ name: 'agent-pid' })), 'SIGTERM');
  await until({ label: 'durable interruption after loss of the runtime', check: () => f.records()[0].status === 'interrupted' });
  await f.page.getByText(unavailable, { exact: true }).last().waitFor();
  assert.equal(f.records()[0].id, run.id);
  assert.deepEqual(f.records()[0].calls.map(({ operationId }) => operationId), run.calls.map(({ operationId }) => operationId));
  assert.equal(f.requests.length, 1);
  assertSingleLeadEffect(f);
});

test('picker 41 variant reports a failed probe, then Rescan saves the exact installed model', { timeout: 180_000 }, async t => {
  const f = await startFixture({ t, probe: true });
  await f.page.getByText('Could not check local AI tools. Rescan to try again.', { exact: true }).waitFor();
  const choose = f.page.getByRole('button', { name: 'Choose agent', exact: true });
  await choose.click();
  await f.page.getByRole('button', { name: 'Rescan PATH', exact: true }).click();
  await until({ label: 'saved exact picker model', check: async () => {
    const { settings, runtimes } = await f.api({ path: '/api/assistant/settings' });
    return runtimes.some(({ runtimeId, available, models }) => runtimeId === 'antigravity' && available &&
      models.length === 1 && models[0].id === exactModel) &&
      settings.runtimeId === 'antigravity' && settings.model === exactModel;
  } });
  await f.page.reload();
  await openChat(f);
  assert.equal((await f.api({ path: '/api/assistant/settings' })).settings.model, exactModel);
  await f.page.getByRole('button', { name: /^Model: .*Neon/i }).waitFor();
  assert.deepEqual(f.records(), []);
});
