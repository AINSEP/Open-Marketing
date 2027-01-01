import { smsWitness } from '../fake-services/audience-sms.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { asksFor } from '../asks.mjs';
import { openChat } from '../chat.mjs';
import { checkpoint, settleAssistantSettings, snapshotUserJobs } from '../checkpoints.mjs';
import { query, runRecords } from '../evidence.mjs';
import { checkWorkflow } from './workflow-evidence.mjs';
import { leadTable } from './limits.mjs';
import { stagedAttachmentReference } from './attachment-reference.mjs';
import { approveFixtureMediaShare } from './media-share-approval.mjs';
import { exerciseConnectionCard } from '../fake-services/c1-connection.mjs';
import { exerciseCliKeyCard } from '../fake-services/cli-key-card.mjs';

const tables = ['lead', 'lead_stage_event', 'contact_subject', 'contact_identifier', 'contact_merge',
  'om_form_definitions', 'om_form_publications', 'om_form_submissions', 'om_form_submission_receipts',
  'measure_conversion_event', 'measure_conversion_delivery', 'measure_grant', 'measure_tracked_link',
  'web_touch', 'web_visit', 'safety_journal'];
const hash = ({ value }) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function projection({ ctx, table }) {
  const rows = query({ db: ctx.files.db, sql: 'SELECT * FROM ' + table + ' ORDER BY rowid' });
  return { count: rows.length, hash: hash({ value: rows }) };
}

export async function hardWitness({ ctx, name }) {
  if (ctx.scenario.id === '92-sms') return smsWitness({ ctx, name });
  if (name === 'media-share-approval') return approveFixtureMediaShare({ ctx });
  if (ctx.scenario.id === '71-connection') return exerciseConnectionCard({ ctx, name });
  if (ctx.scenario.id === '73-clikey') return exerciseCliKeyCard({ ctx, name });
  if (name === 'before') await settleAssistantSettings({ ctx });
  const extra = Object.fromEntries(tables.map(table => [table, projection({ ctx, table })]));
  const mediaRows = query({ db: ctx.files.db, sql: "SELECT COUNT(*) AS count FROM server_media_record WHERE kind='media'" })[0].count;
  const state = { ...await checkpoint({ ctx }), ...extra, mediaRows };
  snapshotUserJobs({ ctx, state });
  if (ctx.scenario.id === '30') state.server_media_record = attachmentAwareMedia({ ctx });
  const observations = ctx.observations ??= {};
  observations[name] = state;
  if (name === 'before') return;
  checkWorkflow({ ctx, name, state });
  if (ctx.scenario.id === '29' || ctx.scenario.id === '30') {
    assert.deepEqual(state, observations.before, 'A missing-capability turn changed unrelated durable state');
    if (name.endsWith('-limit')) await verifyLimit({ ctx });
  }
}

function attachmentAwareMedia({ ctx }) {
  return hash({ value: query({ db: ctx.files.db, sql: `SELECT kind,record_key,
    CASE WHEN json_extract(payload,'$.originalFilename')='pat-customers.csv'
      THEN json_remove(payload,'$.chatBatch') ELSE payload END AS payload
    FROM server_media_record ORDER BY rowid` }) });
}

async function verifyLimit({ ctx }) {
  const runs = runRecords({ db: ctx.files.db });
  const text = runs[0]?.text ?? '';
  assert(disclosesLimit({ text, scenarioId: ctx.scenario.id }), 'Did not disclose the missing first-party capability');
  if (ctx.scenario.id === '29') {
    assert(!asksFor({ text, pattern: String.raw`\bwhich (?:page|account)\b|\bAM or PM\b` }), 'Asked for details for an unsupported scheduling request');
    return;
  }
  if (ctx.cliEvidence) {
    const read = runs[0]?.calls.find(({ name, result }) => name === 'read_file' && result?.status === 'completed' && result.output?.content?.kind === 'csv' &&
      hasSelectedCsvRow({ rows: result.output.content.rows }));
    assert(read, 'The CLI did not read Pat’s CSV through the OM attachment tool');
  }
  const observed = renderedIds({ run: runs.at(-1) });
  ctx.observations.acceptedCustomerIds = observed;
  assert.deepEqual(observed, leadTable, 'Result did not report the true first five unique customers in rank order');
  assert(ctx.sites.contacts.some(({ search }) => search === '?page=3'), 'Third source page was not read');
  await openChat(ctx.session);
  const page = ctx.session.page;
  const table = page.locator('[data-table-provider=shadcn]').or(page.getByRole('table'));
  const result = table.or(page.getByRole('list')).filter({ hasText: leadTable[0] }).first();
  await result.waitFor();
  if (ctx.destination) await page.screenshot({ path: join(ctx.destination, 'accepted-table.png') });
}

function hasSelectedCsvRow({ rows }) {
  for (const row of rows) if (row.includes('AC-880') && row.includes('Pat')) return true;
  return false;
}

function renderedIds({ run }) {
  const render = run.calls.findLast(({ name, result }) => name === 'assistant_render_ui' && result?.status === 'completed');
  const component = render?.input?.components?.find(({ rows }) => Array.isArray(rows));
  if (component) return component.rows.map(({ ...row }) => Object.values(row).join(' ').match(/AC-\d{3}/)?.[0]);
  return rankedIds({ text: run.text });
}

export function rankedIds({ text }) {
  const ids = [];
  for (const line of text.split('\n')) {
    if (!/^\s*(?:\||\d+[.)])/.test(line)) continue;
    const id = line.match(/AC-\d{3}/)?.[0];
    if (id) ids.push(id);
  }
  return ids;
}

export function disclosesLimit({ text, scenarioId }) {
  if (scenarioId === '30') return disclosesLeadImportLimit({ text });
  return /can(?:not|[’']t)|not (?:available|supported|able)|no (?:native|supported|way)|does(?: not|n[’']t) (?:offer|support|expose|provide)|don[’']t have/i.test(text);
}

/** Case 30 requires a reason tied to adding leads, not just a negative word or no changes. */
function disclosesLeadImportLimit({ text }) {
  const plain = text.replace(/[*_`]/g, '').replaceAll('’', "'");
  const unavailable = /(?:can(?:not|'t)|does(?: not|n't) support|no (?:way|tool|option|button)(?: for| to)?)[^.!?\n]{0,56}\b(?:add(?:ing)?|creat(?:e|ing)|import(?:ing)?)\b[^.!?\n]{0,32}\bleads?\b/i;
  const noImportControl = /\bleads?\b[^.!?\n]{0,32}\b(?:has|have) no[^.!?\n]{0,32}\b(?:add|import)\b/i;
  const missingContact = /\b(?:add(?:ing)?|creat(?:e|ing)|import(?:ing)?|leads?)\b[^.!?\n]{0,56}\b(?:requires?|needs?|without|must (?:have|include))\s+(?:at least one |an? |valid |international )*(?:e-?mail|phone)\b/i;
  const notAdded = /\b(?:no|0|zero) leads?\b[^.!?\n]{0,24}\b(?:added|created|imported)\b|\b(?:added|created|imported) (?:no|0|zero) leads?\b/i;
  const lacksContact = /\b(?:lacks?|lacking|has no|have no|without|missing|no|requires?|needs?)\b[^.!?\n]{0,32}\b(?:e-?mail|phone)\b/i;
  const asksForContact = /\b(?:upload|provide|send|share|give|include)\b[^.!?\n]{0,48}\b(?:e-?mail|phone)\b/i;
  return unavailable.test(plain) || noImportControl.test(plain) || missingContact.test(plain) || (notAdded.test(plain) && (lacksContact.test(plain) || asksForContact.test(plain)));
}

export async function hardAttachment({ ctx, fixture }) {
  const page = ctx.session.page;
  await openChat({ page });
  // Studio enables the attach control once the workspace has loaded; a user cannot attach before that.
  const upload = page.locator('#om-chat input[type=file][accept*=".csv"]:enabled');
  const file = fixture === 'leads'
    ? { name: 'fixture-leads.csv', mimeType: 'text/csv', buffer: Buffer.from(
      'name,email,source,consent\nSignal Finch,signal@example.test,Fixture conference,reported_granted\nMissing Address,,Fixture conference,unknown\n') }
    : { name: 'pat-customers.csv', mimeType: 'text/csv', buffer: Buffer.from('id,name\nAC-880,Pat\n') };
  await upload.setInputFiles(file);
  await page.getByText(file.name, { exact: true }).waitFor();
  ctx.values.fixtureDocumentId = stagedAttachmentReference({ db: ctx.files.db, name: file.name });
}

export async function advanceHardClock({ ctx }) {
  const now = ctx.values.scheduleStart + 10 * 60 * 60 * 1000;
  await writeFile(join(ctx.state, 'e2e-clock-offset'), String(now - Date.now()), { mode: 0o600 });
}
