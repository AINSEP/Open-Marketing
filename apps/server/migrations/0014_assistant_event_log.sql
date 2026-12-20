-- Snapshot of SQLITE_EVENT_LOG_SCHEMA from @jini-ai/daemon 0.7.23.
-- Keep OM's run foreign key and unique event identity constraints on the shared entry table.
CREATE TABLE IF NOT EXISTS jini_event_log_runs (
  run_id TEXT PRIMARY KEY,
  next_cursor INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS jini_event_log_entries (
  run_id TEXT NOT NULL REFERENCES om_assistant_runs(run_id),
  cursor INTEGER NOT NULL,
  event TEXT NOT NULL,
  data TEXT NOT NULL,
  recorded_at INTEGER NOT NULL,
  dedupe_key TEXT,
  PRIMARY KEY (run_id, cursor)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_jini_event_log_entries_dedupe
  ON jini_event_log_entries (run_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL;

INSERT INTO jini_event_log_runs (run_id, next_cursor)
SELECT run_id, MAX(sequence) + 1 FROM om_assistant_events GROUP BY run_id;

-- Preserve old JSON byte-for-byte for idempotency. Legacy evidence had no storage timestamp.
INSERT INTO jini_event_log_entries (run_id, cursor, event, data, recorded_at, dedupe_key)
SELECT run_id, sequence,
  CASE WHEN json_valid(event_json) THEN COALESCE(json_extract(event_json, '$.kind'), '') ELSE '' END,
  event_json, 0, event_id
FROM om_assistant_events;

DROP TABLE om_assistant_events;
