import assert from 'node:assert/strict';
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { until } from '../environment.mjs';
import { matches, query } from '../evidence.mjs';
import { witnessedGateways } from './execute-evidence.mjs';

const unlinked = { connectionId: 'fixture-connection', accountId: '123' };

/** Catalog tools that need a real account or credential to succeed, with an input each must refuse. */
const refusedInputs = [
  { names: /^(?:vendor_.*_campaign_deploy_paused|vendor_linkedin_ads_(?:activate|set_budget)|vendor_tiktok_ads_tiktok_ads_activate_entity)$/,
    input: { ...unlinked, arguments: {} } },
  { names: /^vendor_(?:meta_ads_setup_check_v1|linkedin_ads_lead_forms-list_v1)$/,
    input: { ...unlinked, arguments: { unexpected: true } } },
];

export async function copyToolCatalog({ ctx }) {
  const source = join(ctx.state, 'tool-catalog.json');
  await copyFile(source, join(ctx.destination, 'tool-catalog.json'));
  const catalog = JSON.parse(await readFile(source, 'utf8'));
  ctx.coveredTools ??= [];
  await qualifyManualLead({ ctx });
  await exerciseSwipeLibrary({ ctx });
  await exerciseStorageSetting({ ctx, tool: 'om_database_backup', defaults: { enabled: true, keep: 3 }, change: { enabled: true, keep: 5 } });
  await exerciseStorageSetting({ ctx, tool: 'om_diagnostic_retention', defaults: { enabled: true, days: 60 }, change: { enabled: true, days: 90 } });
  await exerciseDiagnosticExport({ ctx });
  await exerciseAccountFreeReads({ ctx, catalog });
  for (const { name, available } of catalog) {
    const refused = refusedInputs.find(({ names }) => names.test(name));
    if (available && refused) await checkRefusedInput({ ctx, name, input: refused.input });
  }
  await exerciseHelperRecovery({ ctx });
}

/** Read the helper owned by this isolated scenario's server from its own diagnostics. */
async function fixtureHelperPid({ ctx }) {
  const { groups } = await ctx.api({ path: '/api/diagnostics/memory' });
  const agent = groups.find(({ id }) => id === 'agent');
  return agent?.processes.find(({ role }) => role === 'agent')?.pid;
}

function stopFixtureHelper({ pid }) {
  assert(Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid, 'Expected the fixture helper PID');
  process.kill(pid, 'SIGTERM');
}

async function replacementHelper({ ctx, previousPid }) {
  return until({ label: 'replacement fixture helper', timeout: 25_000, check: async () => {
    const pid = await fixtureHelperPid({ ctx });
    return pid && pid !== previousPid && pid;
  } });
}

/** Exhaust the real helper's retry budget, then recover through the signed-in owner's tool call. */
async function exerciseHelperRecovery({ ctx }) {
  assert(!ctx.live && ctx.scenario.id === '60', 'Helper coverage requires the isolated catalog fixture');
  const { origin, page } = ctx.session;
  const status = 'om_assistant_helper_status';
  const restart = 'om_assistant_helper_restart';
  const call = async ({ name }) => {
    const response = await page.request.post(origin + '/api/tools/call', {
      headers: { origin }, data: { name, operationId: randomUUID(), input: {} },
    });
    const result = await response.json();
    assert(result.ok, name + ' failed: ' + JSON.stringify(result.error));
    return result.value;
  };
  assert.deepEqual(await call({ name: status }), { status: 'completed', output: { state: 'running' } });
  let pid = await fixtureHelperPid({ ctx });
  for (let attempt = 0; attempt < 3; attempt++) {
    stopFixtureHelper({ pid });
    pid = await replacementHelper({ ctx, previousPid: pid });
  }
  stopFixtureHelper({ pid });
  await until({ label: 'helper stopped after retry limit', check: async () =>
    (await ctx.api({ path: '/api/assistant/helper' })).state === 'stopped' });
  assert.deepEqual(await call({ name: status }), { status: 'completed', output: { state: 'stopped' } });
  assert.deepEqual(await call({ name: restart }), { status: 'completed', output: { state: 'running' } });
  await replacementHelper({ ctx, previousPid: pid });
  assert.deepEqual(await call({ name: status }), { status: 'completed', output: { state: 'running' } });
  ctx.coveredTools.push(status, restart);
}

/** Turn export on for a receiver on this computer, then off again so later steps send nothing. */
async function exerciseDiagnosticExport({ ctx }) {
  const off = { enabled: false };
  const on = { enabled: true, target: { endpoint: 'http://127.0.0.1:4318', credentialRef: null }, kinds: ['metric'],
    aiFields: { model: false, toolNames: false, tokens: false } };
  const setting = { ctx, tool: 'om_diagnostic_export', saved: ({ output }) => output.settings };
  await exerciseStorageSetting({ ...setting, defaults: off, change: on });
  await exerciseStorageSetting({ ...setting, defaults: on, change: off });
}

/** These tools accept calls through the catalog. Argument validation must run before a card or egress. */
async function checkRefusedInput({ ctx, name, input }) {
  const { origin, page } = ctx.session;
  const operationId = randomUUID();
  const response = await page.request.post(origin + '/api/tools/call', {
    headers: { origin },
    data: { name, operationId, input: { operationId, ...input } },
  });
  const payload = await response.json();
  assert.equal(payload.error?.code, 'invalid_input', 'Malformed tool arguments must reach validation for ' + name);
  assert.equal(query({ db: ctx.files.db, sql: "SELECT COUNT(*) AS n FROM safety_confirmations WHERE json_extract(payload,'$.operationId')=?", params: [operationId] })[0].n,
    0, 'Malformed tool arguments opened a card for ' + name);
  ctx.coveredTools.push(name);
}

/** No account is linked: there are no setup targets, and no online calendar tool is offered. */
async function exerciseAccountFreeReads({ ctx, catalog }) {
  const targets = await ctx.api({ path: '/api/tools/call', body: { name: 'om_campaign_setup_check', operationId: randomUUID(), input: {} } });
  assert.equal(targets.status, 'completed');
  assert.deepEqual(targets.output, { items: [], hasMore: false });
  assert.deepEqual(catalog.filter(({ name }) => /^mcp_[a-f0-9]{16}_calendar_/.test(name)), [],
    'Online calendar tools must stay hidden until a calendar account can be connected');
  ctx.coveredTools.push('om_campaign_setup_check');
}

async function qualifyManualLead({ ctx }) {
  const path = '/api/tools/call';
  const added = await ctx.api({ path, body: { name: 'om_leads_add', operationId: randomUUID(),
    input: { name: 'Fixture lead', source: 'Fixture', email: 'coverage@example.invalid', consent: 'unknown' } } });
  assert.equal(added.status, 'completed');
  const { leadId, revision } = added.output;
  const result = await ctx.api({ path, body: { name: 'om_leads_set_stage', operationId: randomUUID(),
    input: { leadId, expectedRevision: revision, changeId: randomUUID(), to: 'qualified' } } });
  assert.equal(result.status, 'completed');
  assert.equal(result.output.stage, 'qualified');
  const rows = query({ db: ctx.files.db, sql: 'SELECT stage, revision FROM lead WHERE lead_id=?', params: [leadId] });
  assert.deepEqual(rows, [{ stage: 'qualified', revision: revision + 1 }]);
  ctx.coveredTools.push('om_leads_set_stage');
}

/** Exercise local records through the shared owner endpoint and exact destructive card. */
async function exerciseSwipeLibrary({ ctx }) {
  assert(!ctx.live, 'Swipe coverage uses a synthetic local record');
  const call = ({ name, operationId = randomUUID(), input }) =>
    ctx.api({ path: '/api/tools/call', body: { name, operationId, input } });
  const entry = { title: 'Fixture heading', sourceLink: 'https://example.invalid/idea', note: 'Try a shorter heading.', tags: ['fixture'] };
  const saved = await call({ name: 'om_swipe_add', input: entry });
  assert.equal(saved.status, 'completed');
  const { id } = saved.output;
  assert.deepEqual(saved.output, { ...entry, id });
  const search = () => call({ name: 'om_swipe_search', input: { query: entry.title, tag: 'fixture' } });
  assert.deepEqual((await search()).output, { items: [saved.output] });
  const operationId = randomUUID();
  const requested = await call({ name: 'om_swipe_remove', operationId, input: { id } });
  assert.equal(requested.status, 'pending');
  const path = '/api/safety/approvals/' + encodeURIComponent(requested.cardId);
  const card = await ctx.api({ path });
  assert(matches({ value: card, expected: { operationId, classification: 'destructive',
    arguments: { tool: 'om_swipe_remove', input: { id } } } }));
  assert.deepEqual(card.allowedChoices, ['allow', 'cancel']);
  assert.deepEqual((await search()).output, { items: [saved.output] });
  await ctx.api({ path: path + '/answer', body: { cardId: card.cardId, operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } });
  const receipt = await until({ label: 'swipe removal receipt', check: async () => {
    const current = await ctx.api({ path: '/api/tools/operations/' + operationId });
    return current.status !== 'pending' && current;
  } });
  assert.equal(receipt.status, 'completed');
  assert.deepEqual(receipt.output, { id, deleted: true });
  assert.deepEqual((await search()).output, { items: [] });
  ctx.coveredTools.push('om_swipe_add', 'om_swipe_search', 'om_swipe_remove');
}

/** Read a local storage setting, then change it: nothing is saved until the exact card is allowed. */
async function exerciseStorageSetting({ ctx, tool, defaults, change, saved = ({ output }) => output }) {
  const call = ({ name, operationId = randomUUID(), input }) =>
    ctx.api({ path: '/api/tools/call', body: { name, operationId, input } });
  const current = async () => {
    const read = await call({ name: tool + '_get', input: {} });
    assert.equal(read.status, 'completed');
    return saved({ output: read.output });
  };
  assert(matches({ value: await current(), expected: defaults }), 'Unexpected default for ' + tool);
  const operationId = randomUUID();
  const requested = await call({ name: tool + '_set', operationId, input: change });
  assert.equal(requested.status, 'pending');
  const path = '/api/safety/approvals/' + encodeURIComponent(requested.cardId);
  const card = await ctx.api({ path });
  assert(matches({ value: card, expected: { operationId, arguments: { tool: tool + '_set', input: change } } }));
  assert(matches({ value: await current(), expected: defaults }), tool + ' changed before approval');
  await ctx.api({ path: path + '/answer', body: { cardId: card.cardId, operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } });
  const receipt = await until({ label: tool + ' receipt', check: async () => {
    const operation = await ctx.api({ path: '/api/tools/operations/' + operationId });
    return operation.status !== 'pending' && operation;
  } });
  assert.equal(receipt.status, 'completed');
  assert(matches({ value: await current(), expected: change }), tool + ' did not save the change');
  ctx.coveredTools.push(tool + '_get', tool + '_set');
}

export function rememberToolEvidence({ ctx, expected }) {
  (ctx.coveredTools ??= []).push(...expected.filter(behaviorAssertion).map(({ name }) => name));
}

function behaviorAssertion({ name, result, receipt }) {
  return typeof name === 'string' && !name.includes('{{') && (result?.output !== undefined || result?.error?.code !== undefined || receipt?.status !== undefined);
}

/** Verify the actual dispatcher receipt for Studio actions outside assistant runs. */
export function rememberOperationEvidence({ ctx, expected }) {
  for (const { name, input, state } of expected) {
    const rows = query({ db: ctx.files.db, sql: `SELECT payload FROM server_tool_operations
      WHERE status=? AND json_extract(payload,'$.call.name')=? AND json_extract(payload,'$.context.runId') IS NULL`,
      params: [state.status, name] });
    const call = input === undefined ? { name } : { name, input };
    assert(rows.some(({ payload }) => matches({ value: JSON.parse(payload), expected: { call, state } })),
      'Missing Studio operation evidence for ' + name);
    ctx.coveredTools.push(name);
  }
}

export async function captureStudioActions({ ctx, scope, label }) {
  ctx.studioActions ??= new Map();
  for (const action of await scope.locator('[data-action]:visible').all()) {
    const name = await action.getAttribute('data-action');
    if (!name) continue;
    const tool = name === 'navigate' ? 'page.navigate' : name;
    const key = label + ' → ' + name;
    ctx.studioActions.set(key, { surface: 'Studio', action: key, tools: [tool] });
  }
}

export async function writeToolEvidence({ ctx, result }) {
  if (!result.pass || ctx.live) return;
  assert(ctx.destination, 'Missing tool coverage artifact directory');
  (ctx.coveredTools ??= []).push(...await witnessedGateways({ ctx }));
  if (ctx.coveredTools?.length) await writeFile(join(ctx.destination, 'covered-tools.json'),
    JSON.stringify([...new Set(ctx.coveredTools)]), { mode: 0o600 });
  if (ctx.studioActions?.size) await writeFile(join(ctx.destination, 'studio-actions.json'),
    JSON.stringify([...ctx.studioActions.values()]), { mode: 0o600 });
}
