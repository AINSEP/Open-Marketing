/** Jobs in every finished state and trashed items. Direct rows are safe in this throwaway database only. */
import { DatabaseSync } from 'node:sqlite';

const states = ['succeeded', 'failed', 'denied', 'reconcile', 'cancelled'];

export async function jobs({ ctx, tool, many }) {
  const { workspaceId, id } = await tool({ name: 'om_workspace_current', input: {} });
  const db = new DatabaseSync(ctx.files.db);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    const insert = db.prepare('INSERT INTO job (id, tenant_id, idempotency_key, request_digest, operation, payload, state, attempts, available_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)');
    await many({ label: 'jobs', count: 30, work: async ({ i }) => {
      const at = Date.now() - i * 9 * 86_400_000;
      insert.run('seed-job-' + i, workspaceId ?? id, 'seed-job-' + i, 'seed', ['campaign.deploy', 'posts.publish', 'media.render'][i % 3], '{}',
        states[i % states.length], i % 4, at, at);
    } });
  } finally { db.close(); }
}

export async function trash({ api, tool, many }) {
  const media = (await api({ path: '/api/media' })).items ?? [];
  await many({ label: 'trashed media', count: Math.min(media.length, 3), work: ({ i }) => tool({ name: 'om_media_trash', input: { assetId: media.at(-1 - i).id } }) });
  for (const [label, make, remove] of [['trashed documents', 'om_doc_create', 'om_doc_trash'], ['trashed sheets', 'om_sheet_create', 'om_sheet_trash']]) {
    await many({ label: label, count: 4, work: async ({ i }) => {
      const made = await tool({ name: make, input: { title: 'Old draft ' + (i + 1) } });
      return tool({ name: remove, input: { id: made.id, revision: made.revision } });
    } });
  }
}
