import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { messagingFetch } from './messaging.mjs';
import { rows } from '../evidence.mjs';

const Database = createRequire(new URL('../../../apps/server/package.json', import.meta.url))('better-sqlite3');

const log = 'fixture-sms.jsonl';
const recipient = '+12025550123';

// A manual lead's reported consent does not grant permission to send. Arrange one
// existing opt-in and leave the second tagged phone without a policy record.
function seedSmsConsent({ ctx }) {
  assert(!ctx.live && ctx.scenario.id === '92-sms');
  const db = new Database(ctx.files.db, { fileMustExist: true });
  try {
    const { ownerId, workspaceId, subjectId } = db.prepare(`SELECT owner_id AS ownerId,
      workspace_id AS workspaceId, subject_id AS subjectId FROM contact_identifier
      WHERE kind='phone' AND normalized_value=?`).get(recipient);
    const evidence = { scope: { ownerId, workspaceId }, subjectId, id: 'opening-opt-in', sourceId: 'fixture',
      kind: 'consent', recordedAt: 1000, consent: { scope: 'channel', target: 'sms', purpose: 'marketing_sms',
        status: 'granted', start: 0, end: 253402300799999 } };
    db.prepare(`INSERT INTO policy_evidence(owner_id, workspace_id, id, subject_id, kind, recorded_at, source_id, payload)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(ownerId, workspaceId, evidence.id, subjectId, evidence.kind,
      evidence.recordedAt, evidence.sourceId, JSON.stringify(evidence));
  } finally { db.close(); }
}

export function configureAudienceSms({ plugins }) {
  const fixture = messagingFetch({ recipient, accountSid: 'AC' + '1'.repeat(32), messageSid: 'SM' + '2'.repeat(32) });
  const fallback = plugins.fetch;
  /** @type {typeof globalThis.fetch} */
  const guarded = async (input, init) => {
    const request = new Request(input, init);
    const response = await fixture(request.url, { method: request.method });
    if (!response.ok) return fallback(input, init);
    if (request.method === 'POST') {
      const fields = [...new URLSearchParams(await request.text())];
      await appendFile(join(process.env.OM_STATE_ROOT, log), JSON.stringify(fields) + '\n', { mode: 0o600 });
    }
    return response;
  };
  plugins.fetch = guarded;
}

export function smsWitness({ ctx, name }) {
  if (name === 'sms-consent') return seedSmsConsent({ ctx });
  assert(['sms-empty', 'sms-delivered'].includes(name));
  const delivered = name === 'sms-delivered';
  const sent = rows({ file: join(ctx.state, log) });
  const expected = [['MessagingServiceSid', 'MG' + '2'.repeat(32)], ['To', recipient], ['Body', 'Doors open at noon.\nReply STOP to opt out.']];
  assert.deepEqual(sent, delivered ? [expected] : []);
}
