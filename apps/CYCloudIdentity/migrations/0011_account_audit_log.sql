-- Account log (帳號紀錄): keep who acted and who was affected readable after an
-- Employee is renamed or deleted, and page account events without scanning SSO traffic.
ALTER TABLE identity_audit_events ADD COLUMN actor_employee_no TEXT;
ALTER TABLE identity_audit_events ADD COLUMN actor_name TEXT;
ALTER TABLE identity_audit_events ADD COLUMN target_employee_no TEXT;
ALTER TABLE identity_audit_events ADD COLUMN target_name TEXT;

-- Existing rows: the current number and name of people who still exist.
UPDATE identity_audit_events
   SET actor_employee_no = (SELECT employee_no FROM employees WHERE employee_id = actor_employee_id),
       actor_name = (SELECT name FROM employees WHERE employee_id = actor_employee_id),
       target_employee_no = (SELECT employee_no FROM employees WHERE employee_id = target_employee_id),
       target_name = (SELECT name FROM employees WHERE employee_id = target_employee_id)
 WHERE actor_employee_id IS NOT NULL OR target_employee_id IS NOT NULL;

-- Every writer gets the snapshot, including writers added later.
CREATE TRIGGER trg_identity_audit_person_snapshot
AFTER INSERT ON identity_audit_events
WHEN NEW.actor_employee_id IS NOT NULL OR NEW.target_employee_id IS NOT NULL
BEGIN
    UPDATE identity_audit_events
       SET actor_employee_no = COALESCE(NEW.actor_employee_no, (SELECT employee_no FROM employees WHERE employee_id = NEW.actor_employee_id)),
           actor_name = COALESCE(NEW.actor_name, (SELECT name FROM employees WHERE employee_id = NEW.actor_employee_id)),
           target_employee_no = COALESCE(NEW.target_employee_no, (SELECT employee_no FROM employees WHERE employee_id = NEW.target_employee_id)),
           target_name = COALESCE(NEW.target_name, (SELECT name FROM employees WHERE employee_id = NEW.target_employee_id))
     WHERE event_id = NEW.event_id;
END;

CREATE INDEX idx_identity_audit_account_log
    ON identity_audit_events(workspace_id, created_at DESC, event_id DESC)
    WHERE event_type NOT IN ('sso_handoff_issued', 'sso_handoff_redeemed');
