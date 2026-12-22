-- Notes. The first tables and triggers are Jini's notes schema (@jini-ai/office 0.7.46, notesSchemaV1), copied so
-- this file's checksum never changes when the package does.
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, tags TEXT NOT NULL CHECK(json_valid(tags)),
  revision INTEGER NOT NULL, updated_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS notes_links (
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('note', 'task', 'pdf', 'document')),
  target_id TEXT NOT NULL,
  PRIMARY KEY (note_id, kind, target_id)
) STRICT;
CREATE INDEX IF NOT EXISTS notes_links_target ON notes_links(kind, target_id);
CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
  title, body, tags, content='notes', content_rowid='rowid', tokenize='unicode61'
);
CREATE TRIGGER IF NOT EXISTS notes_fts_insert AFTER INSERT ON notes BEGIN
  INSERT INTO notes_fts(rowid, title, body, tags) VALUES (new.rowid, new.title, new.body, new.tags);
END;
CREATE TRIGGER IF NOT EXISTS notes_fts_update AFTER UPDATE ON notes BEGIN
  INSERT INTO notes_fts(notes_fts, rowid, title, body, tags) VALUES ('delete', old.rowid, old.title, old.body, old.tags);
  INSERT INTO notes_fts(rowid, title, body, tags) VALUES (new.rowid, new.title, new.body, new.tags);
END;
CREATE TRIGGER IF NOT EXISTS notes_fts_delete AFTER DELETE ON notes BEGIN
  INSERT INTO notes_fts(notes_fts, rowid, title, body, tags) VALUES ('delete', old.rowid, old.title, old.body, old.tags);
END;

-- Jini's notes have no owner or trash, so both live here. A note without a row is invisible to every workspace.
CREATE TABLE om_note_scope (
  note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL,
  trashed_at INTEGER
) STRICT;
CREATE INDEX om_note_scope_workspace ON om_note_scope(workspace_id, trashed_at);
