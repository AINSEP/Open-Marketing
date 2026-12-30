-- Chat replay keeps its own display evidence. Engine records remain the source for live authority.
CREATE TABLE IF NOT EXISTS om_chat_turns (
  run_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running','completed','cancelled','interrupted')),
  expires_at INTEGER NOT NULL,
  mode TEXT,
  runtime_id TEXT,
  model TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER
);

CREATE INDEX IF NOT EXISTS om_chat_turns_conversation
  ON om_chat_turns(owner_id, workspace_id, conversation_id);

CREATE TABLE IF NOT EXISTS om_chat_turn_events (
  run_id TEXT NOT NULL REFERENCES om_chat_turns(run_id),
  cursor INTEGER NOT NULL,
  event TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (run_id, cursor)
);

-- Existing copies win on retry, including any text already scrubbed from them.
INSERT INTO om_chat_turns (run_id, owner_id, workspace_id, conversation_id, message_id, status, expires_at,
                           mode, runtime_id, model, input_tokens, output_tokens)
SELECT r.run_id, r.owner_id, r.workspace_id, r.conversation_id, r.message_id, r.status, r.expires_at,
  CASE WHEN json_valid(r.settings_json) THEN json_extract(r.settings_json, '$.settings.mode') END,
  CASE WHEN json_valid(r.settings_json) THEN json_extract(r.settings_json, '$.settings.runtimeId') END,
  CASE WHEN json_valid(r.settings_json) THEN json_extract(r.settings_json, '$.settings.model') END,
  SUM(u.input_tokens), SUM(u.output_tokens)
FROM om_assistant_runs r
LEFT JOIN om_model_usage u ON u.run_id=r.run_id AND u.owner_id=r.owner_id AND u.workspace_id=r.workspace_id
GROUP BY r.run_id
ON CONFLICT (run_id) DO NOTHING;

INSERT INTO om_chat_turn_events (run_id, cursor, event, data)
SELECT run_id, cursor, event, data FROM jini_event_log_entries WHERE true
ON CONFLICT (run_id, cursor) DO NOTHING;

-- Keep acceptance, streaming replay and settlement in their existing transactions.
CREATE TRIGGER IF NOT EXISTS om_chat_turn_accepted AFTER INSERT ON om_assistant_runs
BEGIN
  INSERT INTO om_chat_turns (run_id, owner_id, workspace_id, conversation_id, message_id, status, expires_at, mode, runtime_id, model)
  VALUES (NEW.run_id, NEW.owner_id, NEW.workspace_id, NEW.conversation_id, NEW.message_id, NEW.status, NEW.expires_at,
    CASE WHEN json_valid(NEW.settings_json) THEN json_extract(NEW.settings_json, '$.settings.mode') END,
    CASE WHEN json_valid(NEW.settings_json) THEN json_extract(NEW.settings_json, '$.settings.runtimeId') END,
    CASE WHEN json_valid(NEW.settings_json) THEN json_extract(NEW.settings_json, '$.settings.model') END);
END;

CREATE TRIGGER IF NOT EXISTS om_chat_turn_status AFTER UPDATE OF status, expires_at ON om_assistant_runs
WHEN NEW.status <> OLD.status OR NEW.expires_at <> OLD.expires_at
BEGIN
  UPDATE om_chat_turns SET status=NEW.status, expires_at=NEW.expires_at WHERE run_id=NEW.run_id;
END;

-- Corrections to the engine snapshot, including text erasure, also project the safe fields.
CREATE TRIGGER IF NOT EXISTS om_chat_turn_settings AFTER UPDATE OF settings_json ON om_assistant_runs
WHEN NEW.settings_json <> OLD.settings_json
BEGIN
  UPDATE om_chat_turns SET
    mode=CASE WHEN json_valid(NEW.settings_json) THEN json_extract(NEW.settings_json, '$.settings.mode') END,
    runtime_id=CASE WHEN json_valid(NEW.settings_json) THEN json_extract(NEW.settings_json, '$.settings.runtimeId') END,
    model=CASE WHEN json_valid(NEW.settings_json) THEN json_extract(NEW.settings_json, '$.settings.model') END
  WHERE run_id=NEW.run_id;
END;

CREATE TRIGGER IF NOT EXISTS om_chat_turn_event_recorded AFTER INSERT ON jini_event_log_entries
BEGIN
  INSERT INTO om_chat_turn_events (run_id, cursor, event, data)
  VALUES (NEW.run_id, NEW.cursor, NEW.event, NEW.data);
END;

-- A model can report one count and omit the other. Keep an unreported total null.
CREATE TRIGGER IF NOT EXISTS om_chat_turn_usage_recorded AFTER INSERT ON om_model_usage
WHEN NEW.input_tokens IS NOT NULL OR NEW.output_tokens IS NOT NULL
BEGIN
  UPDATE om_chat_turns SET
    input_tokens=CASE WHEN NEW.input_tokens IS NULL THEN input_tokens ELSE COALESCE(input_tokens, 0) + NEW.input_tokens END,
    output_tokens=CASE WHEN NEW.output_tokens IS NULL THEN output_tokens ELSE COALESCE(output_tokens, 0) + NEW.output_tokens END
  WHERE run_id=NEW.run_id AND owner_id=NEW.owner_id AND workspace_id=NEW.workspace_id;
END;
