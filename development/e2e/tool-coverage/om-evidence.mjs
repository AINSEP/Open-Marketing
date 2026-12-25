import assert from 'node:assert/strict';
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { until } from '../environment.mjs';
import { matches, query } from '../evidence.mjs';
import { witnessedGateways } from './execute-evidence.mjs';

export async function copyToolCatalog({ ctx }) {
  const source = join(ctx.state, 'tool-catalog.json');
  await copyFile(source, join(ctx.destination, 'tool-catalog.json'));
  const catalog = JSON.parse(await readFile(source, 'utf8'));
  ctx.coveredTools ??= [];
  await qualifyManualLead({ ctx });
  await exerciseSwipeLibrary({ ctx });
  for (const { name, available } of catalog) {
    if (available && /^(?:vendor_.*_campaign_deploy_paused|vendor_linkedin_ads_(?:activate|set_budget)|vendor_tiktok_ads_tiktok_ads_activate_entity)$/.test(name))
      await checkVendorValidation({ ctx, name });
  }
}

/** These tools now accept calls through the catalog. Plugin argument validation must run before a card or egress. */
async function checkVendorValidation({ ctx, name }) {
  const { origin, page } = ctx.session;
  const operationId = randomUUID();
  const response = await page.request.post(origin + '/api/tools/call', {
    headers: { origin },
    data: { name, operationId, input: { operationId, connectionId: 'fixture-connection', accountId: '123', arguments: {} } },
  });
  const payload = await response.json();
  assert.equal(payload.error?.code, 'invalid_input', 'Malformed plugin arguments must reach validation for ' + name);
  assert.equal(query({ db: ctx.files.db, sql: "SELECT COUNT(*) AS n FROM safety_confirmations WHERE json_extract(payload,'$.operationId')=?", params: [operationId] })[0].n,
    0, 'Malformed plugin arguments opened a card for ' + name);
  ctx.coveredTools.push(name);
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
