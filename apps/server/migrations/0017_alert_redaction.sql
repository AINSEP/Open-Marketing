-- Registered global v45. Changes no rows. A notice stays append-only except for one edit: erasure taking a
-- person's details out of its words. A row below permits that edit once, inside the same transaction.
CREATE TABLE server_alert_redaction (
    owner_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL,
    notice_id TEXT NOT NULL,
    PRIMARY KEY (owner_id, workspace_id, notice_id)
);
DROP TRIGGER server_alert_notice_no_update;
CREATE TRIGGER server_alert_notice_no_update BEFORE UPDATE ON server_alert_notice
    WHEN NOT (NEW.owner_id IS OLD.owner_id AND NEW.workspace_id IS OLD.workspace_id AND NEW.notice_id IS OLD.notice_id
        AND NEW.dedup_key IS OLD.dedup_key AND NEW.created_at IS OLD.created_at
        AND json_extract(NEW.candidate, '$.kind') IS json_extract(OLD.candidate, '$.kind')
        AND json_extract(NEW.candidate, '$.dedupKey') IS json_extract(OLD.candidate, '$.dedupKey')
        AND EXISTS (SELECT 1 FROM server_alert_redaction AS permit WHERE permit.owner_id = OLD.owner_id
            AND permit.workspace_id = OLD.workspace_id AND permit.notice_id = OLD.notice_id))
    BEGIN SELECT RAISE(ABORT, 'Alert notices are append-only'); END;
CREATE TRIGGER server_alert_notice_redacted AFTER UPDATE ON server_alert_notice
    BEGIN DELETE FROM server_alert_redaction
        WHERE owner_id = OLD.owner_id AND workspace_id = OLD.workspace_id AND notice_id = OLD.notice_id; END;
