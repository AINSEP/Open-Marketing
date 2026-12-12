import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

/** Seed one historical notice in the disposable workspace, without starting an alert worker. */
export function seedAlert({ ctx }) {
  assert(!ctx.live, 'Historical alert seeding requires a scripted scenario');
  // The server runs its scheduled alert evaluator, so wait out its write lock (evidence.mjs does the same).
  const db = new DatabaseSync(ctx.files.db, { timeout: 5_000 });
  try {
    const workspaces = db.prepare('SELECT owner_id, workspace_id FROM workspace').all();
    assert.equal(workspaces.length, 1, 'Expected only the fixture workspace');
    const [{ owner_id, workspace_id }] = workspaces;
    const notice = { kind: 'approval_waiting', dedupKey: 'fixture-waiting', cardId: 'fixture-historical-card' };
    db.prepare(`INSERT INTO server_alert_notice (owner_id, workspace_id, notice_id, dedup_key, created_at, candidate)
      VALUES (?, ?, ?, ?, ?, ?)`).run(owner_id, workspace_id, 'fixture-alert', notice.dedupKey, 1, JSON.stringify(notice));
  } finally {
    db.close();
  }
}
