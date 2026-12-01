-- Run evidence outlives deleted transcripts. Conversation and message IDs remain historical references.
ALTER TABLE om_assistant_runs RENAME TO om_assistant_runs_previous;
ALTER TABLE om_assistant_events RENAME TO om_assistant_events_previous;
ALTER TABLE om_model_usage RENAME TO om_model_usage_previous;

CREATE TABLE om_assistant_runs (
 run_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, workspace_id TEXT NOT NULL,
 conversation_id TEXT NOT NULL, message_id TEXT NOT NULL,
 context_json TEXT NOT NULL, settings_json TEXT NOT NULL,
 status TEXT NOT NULL CHECK (status IN ('running','completed','cancelled','interrupted')),
 expires_at INTEGER NOT NULL, retained_bytes INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE om_assistant_events (
 run_id TEXT NOT NULL REFERENCES om_assistant_runs(run_id), sequence INTEGER NOT NULL,
 event_id TEXT NOT NULL, event_json TEXT NOT NULL,
 PRIMARY KEY (run_id, sequence), UNIQUE (run_id, event_id)
);
CREATE TABLE om_model_usage (
 request_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('intent','completion')),
 run_id TEXT NOT NULL REFERENCES om_assistant_runs(run_id), owner_id TEXT NOT NULL, workspace_id TEXT NOT NULL,
 recorded_at BIGINT NOT NULL, input_tokens BIGINT, output_tokens BIGINT, cost_usd DOUBLE PRECISION,
 evidence_json TEXT NOT NULL, PRIMARY KEY (request_id,kind)
);

INSERT INTO om_assistant_runs SELECT * FROM om_assistant_runs_previous;
INSERT INTO om_assistant_events SELECT * FROM om_assistant_events_previous;
INSERT INTO om_model_usage SELECT * FROM om_model_usage_previous;
DROP TABLE om_model_usage_previous;
DROP TABLE om_assistant_events_previous;
DROP TABLE om_assistant_runs_previous;

CREATE INDEX om_model_usage_run ON om_model_usage(owner_id,workspace_id,run_id);
CREATE INDEX om_assistant_runs_active_conversation
 ON om_assistant_runs(owner_id,workspace_id,conversation_id) WHERE status='running';
