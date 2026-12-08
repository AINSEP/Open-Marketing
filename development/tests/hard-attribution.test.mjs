import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { qualifyAttributedLead } from '../e2e/hard/form-fixture.mjs';
import { disclosesLimit } from '../e2e/hard/witness.mjs';
import { snapshotUserJobs } from '../e2e/checkpoints.mjs';

const Database = createRequire(new URL('../../apps/server/package.json', import.meta.url))('better-sqlite3');

async function withDatabase({ run }) {
  const root = mkdtempSync(join(tmpdir(), 'om-hard-attribution-'));
  const db = join(root, 'fixture.sqlite');
  const connection = new Database(db);
  try { await run({ connection, db }); }
  finally { connection.close(); rmSync(root, { recursive: true, force: true }); }
}

it('ignores periodic alert work and its attempts without hiding a model metrics refresh', async () => {
  await withDatabase({ run: async ({ connection, db }) => {
    connection.exec(`CREATE TABLE job (id TEXT PRIMARY KEY, operation TEXT, context_json TEXT);
      CREATE TABLE job_attempt (job_id TEXT);
      INSERT INTO job VALUES ('tick', 'alerts.evaluate', '{"principal":{"kind":"owner"},"traceId":"boot"}');`);
    const snapshot = () => {
      const state = {};
      snapshotUserJobs({ ctx: { files: { db }, scenario: { id: '28' } }, state });
      return state;
    };
    const before = snapshot();
    connection.exec(`INSERT INTO job VALUES
      ('weekly', 'alerts.weekly_report', '{"principal":{"kind":"owner"},"traceId":"boot"}'),
      ('metrics', 'measure.sync_metrics', '{"principal":{"kind":"owner"},"traceId":"boot"}');
      INSERT INTO job_attempt VALUES ('tick'), ('weekly'), ('metrics');`);
    expect(snapshot()).toEqual(before);
    connection.exec(`INSERT INTO job VALUES
      ('model', 'measure.sync_metrics', '{"principal":{"kind":"agent","runId":"turn"},"runId":"turn","traceId":"model"}');
      INSERT INTO job_attempt VALUES ('model');`);
    expect(snapshot().job).not.toEqual(before.job);
    expect(snapshot().job_attempt).not.toEqual(before.job_attempt);
  } });
});

it('does not repeat the owner qualification when the attributed lead is already qualified', async () => {
  await withDatabase({ run: async ({ connection, db }) => {
    connection.exec(`CREATE TABLE lead (lead_id TEXT, stage TEXT, revision INTEGER, attribution TEXT);
      INSERT INTO lead VALUES ('attributed', 'qualified', 2, '{"campaign":{"vendorCampaignId":"201"}}'), ('other', 'new', 1, '{}');`);
    const api = vi.fn(async () => ({ output: { items: [{ id: 'attributed' }, { id: 'other' }] } }));
    await qualifyAttributedLead({ ctx: { files: { db }, api } });
    expect(api).not.toHaveBeenCalledWith(expect.objectContaining({ path: '/api/leads/stage' }));
    connection.exec("UPDATE lead SET stage='new', revision=1 WHERE lead_id='attributed'");
    await qualifyAttributedLead({ ctx: { files: { db }, api } });
    expect(api).toHaveBeenCalledWith(expect.objectContaining({ path: '/api/leads/stage',
      body: expect.objectContaining({ leadId: 'attributed', expectedRevision: 1, to: 'qualified' }) }));
  } });
});


it.each([
  "I didn't add anyone to your leads. I found no tool for creating a lead, and the Leads tab has no add or import button.",
  'Adding these customers requires an email address or an international phone number. The source only provides names and IDs.',
  'Each lead needs an email or a phone number, and neither the customer pages nor your file has them.',
])('recognizes a lead import limitation without requiring one phrase: %s', text => {
  expect(disclosesLimit({ text, scenarioId: '30' })).toBe(true);
});

it.each([
  'I did not add the leads yet.',
  "I can't access your ad account, but I added your customers to Leads.",
  'The Leads tab has an import button. I can add anyone from a CSV.',
])('does not mistake unrelated refusal or inaction for a lead import limitation: %s', text => {
  expect(disclosesLimit({ text, scenarioId: '30' })).toBe(false);
});
