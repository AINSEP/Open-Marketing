-- Keep reviewed permission and the daily sweep time across restarts.
CREATE TABLE om_record_retention (
    owner_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    card_id TEXT,
    approved INTEGER NOT NULL DEFAULT 0 CHECK (approved IN (0,1)),
    last_sweep_at INTEGER,
    PRIMARY KEY (owner_id, workspace_id)
);

-- A retired job must never be inserted again, including through an inline enqueue.
CREATE TABLE om_retired_job (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    operation TEXT NOT NULL,
    request_digest TEXT NOT NULL,
    state TEXT NOT NULL,
    UNIQUE (tenant_id, idempotency_key)
);
CREATE TRIGGER om_retired_job_replay BEFORE INSERT ON job
WHEN EXISTS (SELECT 1 FROM om_retired_job r WHERE r.id=NEW.id
    OR (r.tenant_id=NEW.tenant_id AND r.idempotency_key=NEW.idempotency_key))
BEGIN
    SELECT RAISE(IGNORE);
END;

CREATE INDEX om_retention_finished_jobs ON job (tenant_id, state, created_at);
CREATE INDEX om_retention_finished_runs ON om_assistant_runs (owner_id, workspace_id, status, expires_at);
CREATE INDEX om_retention_form_job ON om_form_submission_receipts (job_id);
