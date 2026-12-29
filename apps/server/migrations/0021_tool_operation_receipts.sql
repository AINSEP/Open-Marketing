ALTER TABLE server_tool_operations ADD COLUMN settled_at INTEGER;

CREATE TABLE om_retired_tool_operation (
    owner_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY (owner_id, workspace_id, operation_id)
);
-- A dispatcher may still hold a terminal object across a sweep. Keep its durable receipt authoritative.
CREATE TRIGGER om_retired_tool_operation_replay BEFORE INSERT ON server_tool_operations
WHEN EXISTS (SELECT 1 FROM om_retired_tool_operation r WHERE r.owner_id=NEW.owner_id
    AND r.workspace_id=NEW.workspace_id AND r.operation_id=NEW.operation_id)
BEGIN
    SELECT RAISE(IGNORE);
END;
