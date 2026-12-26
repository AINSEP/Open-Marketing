CREATE TABLE om_retired_run (
    run_id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    correlation_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    mode TEXT NOT NULL,
    attachments TEXT NOT NULL
);
CREATE INDEX om_retired_run_delivery ON om_retired_run (owner_id, workspace_id, correlation_id);
CREATE TRIGGER om_retired_run_replay BEFORE INSERT ON om_assistant_runs
WHEN EXISTS (SELECT 1 FROM om_retired_run r WHERE r.run_id=NEW.run_id)
BEGIN
    SELECT RAISE(ABORT, 'Run already accepted');
END;
