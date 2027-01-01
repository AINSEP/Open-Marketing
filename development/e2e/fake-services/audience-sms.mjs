import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const Database = createRequire(new URL('../../../apps/server/package.json', import.meta.url))('better-sqlite3');

// A manual lead's reported consent does not grant permission to send. Arrange one
// existing opt-in and leave the second tagged phone without a policy record.
export function seedSmsConsent({ ctx }) {
  assert(!ctx.live && ctx.scenario.id === '92-sms');
  const db = new Database(ctx.files.db, { fileMustExist: true });
  try {
    const { ownerId, workspaceId, subjectId } = db.prepare(`SELECT owner_id AS ownerId,
      workspace_id AS workspaceId, subject_id AS subjectId FROM contact_identifier
      WHERE kind='phone' AND normalized_value=?`).get('+12025550123');
    const evidence = { scope: { ownerId, workspaceId }, subjectId, id: 'opening-opt-in', sourceId: 'fixture',
      kind: 'consent', recordedAt: 1000, consent: { scope: 'channel', target: 'sms', purpose: 'marketing_sms',
        status: 'granted', start: 0, end: 253402300799999 } };
    db.prepare(`INSERT INTO policy_evidence(owner_id, workspace_id, id, subject_id, kind, recorded_at, source_id, payload)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(ownerId, workspaceId, evidence.id, subjectId, evidence.kind,
      evidence.recordedAt, evidence.sourceId, JSON.stringify(evidence));
  } finally { db.close(); }
}
