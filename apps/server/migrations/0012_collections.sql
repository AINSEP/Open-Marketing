-- Workspace collections: Jini content types and entries with OM-owned tables.
-- Every row is scoped by workspace_id; the server binds one workspace per database file.
CREATE TABLE IF NOT EXISTS om_content_types (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  key TEXT NOT NULL,
  label TEXT NOT NULL,
  fields_json TEXT NOT NULL,
  status TEXT NOT NULL,
  version INTEGER NOT NULL,
  tombstoned_at TEXT,
  UNIQUE (workspace_id, key)
);

CREATE TABLE IF NOT EXISTS om_content_type_revisions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  content_type_key TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  op TEXT NOT NULL,
  state_json TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  principal_kind TEXT,
  delegated_by_workspace_id TEXT,
  delegated_by_id TEXT,
  recorded_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS om_content_type_revisions_scope ON om_content_type_revisions (workspace_id, content_type_key, seq);

CREATE TABLE IF NOT EXISTS om_collection_entries (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  type TEXT NOT NULL,
  slug TEXT NOT NULL,
  status TEXT NOT NULL,
  title TEXT NOT NULL,
  body_json TEXT,
  fields_json TEXT NOT NULL,
  published_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL,
  deleted_at TEXT,
  UNIQUE (workspace_id, type, slug)
);
CREATE INDEX IF NOT EXISTS om_collection_entries_workspace_type ON om_collection_entries (workspace_id, type);

CREATE TABLE IF NOT EXISTS om_collection_entry_revisions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  op TEXT NOT NULL,
  state_json TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  delegated_by_workspace_id TEXT,
  delegated_by_id TEXT,
  recorded_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS om_collection_entry_revisions_scope ON om_collection_entry_revisions (workspace_id, entry_id, seq);

-- Durable record of Jini content events. No OM consumer is bound yet; the revision
-- ledgers above remain the authoritative history of each row.
CREATE TABLE IF NOT EXISTS om_collection_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  workspace_id TEXT NOT NULL,
  name TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK(length(payload_json) <= 262144),
  actor_id TEXT,
  actor_kind TEXT
);
CREATE INDEX IF NOT EXISTS om_collection_events_scope ON om_collection_events (workspace_id, seq);
