import assert from 'node:assert/strict';
import { query } from '../evidence.mjs';

/** Read the opaque server-issued ID of the document in the disposable composer batch. */
export function stagedAttachmentReference({ db, name }) {
  const rows = query({ db, sql: `SELECT record_key AS id FROM server_media_record
    WHERE kind='media' AND json_extract(payload,'$.originalFilename')=?
    AND json_extract(payload,'$.chatBatch') IS NOT NULL`, params: [name] });
  assert.equal(rows.length, 1, 'Expected one staged fixture document');
  return rows[0].id;
}
