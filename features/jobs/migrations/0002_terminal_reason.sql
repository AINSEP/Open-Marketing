ALTER TABLE job ADD COLUMN reason TEXT;
CREATE TRIGGER job_terminal_reason AFTER UPDATE OF state ON job
WHEN NEW.state IN ('failed','cancelled') AND OLD.state <> NEW.state
BEGIN
    UPDATE job SET reason = CASE
        WHEN NEW.state = 'cancelled' AND OLD.state IN ('pending','retry') THEN 'cancel_requested'
        WHEN NEW.state = 'cancelled' THEN 'dispatch_cancelled'
        WHEN OLD.state = 'reconcile' THEN 'resolution_failed'
        ELSE 'handler_failed'
    END WHERE id = NEW.id;
END;
