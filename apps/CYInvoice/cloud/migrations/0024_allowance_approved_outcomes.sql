-- Forward-only. An approved allowance/void is ONE business decision: execution
-- after it no longer re-checks the approving manager, device or company card
-- version. AMEGO answers are definite: a documented non-zero g0401/g0501 code
-- means nothing was created; such an approved request is returned and closed.

-- A sent number whose AMEGO answer proved it was not created (or which AMEGO
-- later shows voided by the company). Append-only; ledger stays 'sending'.
CREATE TABLE allowance_provider_outcomes (
 ledger_id TEXT PRIMARY KEY REFERENCES allowance_number_ledger(ledger_id),
 application_id TEXT NOT NULL,
 outcome TEXT NOT NULL CHECK(outcome IN ('rejected','voided_at_provider')),
 provider_code INTEGER CHECK(provider_code IS NULL OR provider_code NOT IN (0,4040161,4040162)),
 recorded_at TEXT NOT NULL
);
CREATE TRIGGER allowance_provider_outcome_source BEFORE INSERT ON allowance_provider_outcomes
WHEN NOT EXISTS(SELECT 1 FROM allowance_number_ledger l WHERE l.ledger_id=NEW.ledger_id
 AND l.application_id=NEW.application_id AND l.status='sending')
 OR (NEW.outcome='rejected' AND NEW.provider_code IS NULL)
BEGIN SELECT RAISE(ABORT,'ALLOWANCE_PROVIDER_OUTCOME_SOURCE_INVALID'); END;
CREATE TRIGGER allowance_provider_outcomes_no_update BEFORE UPDATE ON allowance_provider_outcomes
BEGIN SELECT RAISE(ABORT,'ALLOWANCE_PROVIDER_OUTCOME_PERMANENT'); END;
CREATE TRIGGER allowance_provider_outcomes_no_delete BEFORE DELETE ON allowance_provider_outcomes
BEGIN SELECT RAISE(ABORT,'ALLOWANCE_PROVIDER_OUTCOME_PERMANENT'); END;

-- Returned-and-closed is also reachable from 'approved' when no number exists
-- at AMEGO: every ledger row is reserved, an evidenced 4040161/4040162
-- collision, or a sending row with a recorded definite provider outcome.
DROP TRIGGER allowance_application_transition_guard;
CREATE TRIGGER allowance_application_transition_guard BEFORE UPDATE ON allowance_applications
WHEN NOT (
 NEW.application_id IS OLD.application_id AND NEW.workspace_id IS OLD.workspace_id
 AND NEW.opened_by_device_id IS OLD.opened_by_device_id AND NEW.environment IS OLD.environment
 AND NEW.reference_hash IS OLD.reference_hash AND NEW.request_hash IS OLD.request_hash
 AND NEW.requested_gross IS OLD.requested_gross AND NEW.requester_actor_id IS OLD.requester_actor_id
 AND NEW.created_at IS OLD.created_at AND (
  (NEW.status IS OLD.status AND NEW.revision IS OLD.revision AND NEW.actor_id IS OLD.actor_id
   AND NEW.manager_actor_id IS OLD.manager_actor_id AND NEW.updated_at IS OLD.updated_at
   AND NEW.updated_by_device_id IS OLD.updated_by_device_id
   AND NEW.returned_at IS OLD.returned_at AND NEW.return_ciphertext IS OLD.return_ciphertext)
  OR (OLD.returned_at IS NULL AND NEW.revision=OLD.revision+1 AND (
   (OLD.status='open' AND NEW.status='review' AND NEW.manager_actor_id=NEW.actor_id)
   OR (OLD.status='review' AND NEW.status IN ('approved','rejected') AND NEW.manager_actor_id=OLD.manager_actor_id)
   OR (OLD.status IN ('open','review') AND NEW.status='withdrawn' AND NEW.manager_actor_id IS NULL
    AND NEW.returned_at IS NOT NULL AND NEW.return_ciphertext IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM allowance_execution_approvals g WHERE g.application_id=OLD.application_id)
    AND NOT EXISTS(SELECT 1 FROM allowance_number_ledger l WHERE l.application_id=OLD.application_id))
   OR (OLD.status='approved' AND NEW.status='withdrawn' AND NEW.manager_actor_id IS NULL
    AND NEW.returned_at IS NOT NULL AND NEW.return_ciphertext IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM allowance_number_ledger l WHERE l.application_id=OLD.application_id
     AND NOT (l.status='reserved'
      OR (l.status='occupied_external' AND EXISTS(SELECT 1 FROM allowance_number_rejections r
       WHERE r.ledger_id=l.ledger_id AND r.provider_code=l.collision_code))
      OR (l.status='sending' AND EXISTS(SELECT 1 FROM allowance_provider_outcomes o
       WHERE o.ledger_id=l.ledger_id)))))
  ))
 ))
BEGIN SELECT RAISE(ABORT,'ALLOWANCE_APPLICATION_TRANSITION_INVALID'); END;

-- Reservation: approved request + grant + same seller. The approving device's
-- later state and the company card version are not part of the decision.
DROP TRIGGER allowance_ledger_reservation_guard;
CREATE TRIGGER allowance_ledger_reservation_guard BEFORE INSERT ON allowance_number_ledger
WHEN NEW.status<>'reserved' OR NEW.collision_code IS NOT NULL OR
 substr(NEW.allowance_number,1,9)<>'A'||NEW.allowance_day OR
 NOT EXISTS (
  SELECT 1 FROM allowance_applications a
  JOIN allowance_frozen_requests f ON f.application_id=a.application_id
  JOIN allowance_execution_approvals p ON p.application_id=a.application_id
  JOIN workspaces w ON w.workspace_id=a.workspace_id
  JOIN company_settings c ON c.workspace_id=a.workspace_id
  WHERE a.application_id=NEW.application_id AND a.workspace_id=NEW.workspace_id
  AND a.status='approved' AND a.returned_at IS NULL AND a.revision=p.reviewed_revision+1
  AND a.request_hash=NEW.request_hash AND f.request_hash=NEW.request_hash
  AND f.seller_invoice=NEW.seller_invoice AND f.environment=NEW.environment
  AND f.allowance_day=NEW.allowance_day
  AND p.request_hash=NEW.request_hash
  AND p.manager_actor_id=a.manager_actor_id
  AND c.seller_invoice=f.seller_invoice AND w.status='active'
 ) OR
 (NEW.attempt=1 AND EXISTS(SELECT 1 FROM allowance_number_ledger l
  WHERE l.application_id=NEW.application_id)) OR
 (NEW.attempt<>1 AND NOT EXISTS(
  SELECT 1 FROM allowance_number_ledger prev WHERE prev.application_id=NEW.application_id
  AND prev.attempt=NEW.attempt-1 AND prev.status='occupied_external'
  AND prev.collision_code IN (4040161,4040162))) OR
 (NEW.attempt<>1 AND NEW.attempt<2)
BEGIN SELECT RAISE(ABORT,'ALLOWANCE_RESERVATION_INVALID'); END;

-- One in-flight number per original invoice. A sending row whose definite
-- AMEGO outcome is recorded is no longer in flight.
DROP TRIGGER allowance_ledger_send_fence;
CREATE TRIGGER allowance_ledger_send_fence BEFORE UPDATE OF status ON allowance_number_ledger
WHEN OLD.status='reserved' AND NEW.status='sending' AND (
 NOT EXISTS (
  SELECT 1 FROM allowance_applications a
  JOIN allowance_frozen_requests f ON f.application_id=a.application_id
  JOIN workspaces w ON w.workspace_id=a.workspace_id
  WHERE a.application_id=NEW.application_id AND a.workspace_id=NEW.workspace_id
  AND a.status='approved' AND a.returned_at IS NULL AND a.request_hash=NEW.request_hash
  AND f.request_hash=NEW.request_hash AND w.status='active'
 ) OR EXISTS (
  SELECT 1 FROM allowance_frozen_requests source
  JOIN allowance_frozen_requests competing
   ON competing.seller_invoice=source.seller_invoice
   AND competing.environment=source.environment
   AND competing.original_invoice_fingerprint=source.original_invoice_fingerprint
   AND competing.application_id<>source.application_id
  JOIN allowance_number_ledger other
   ON other.application_id=competing.application_id AND other.status='sending'
  WHERE source.application_id=NEW.application_id
   AND NOT EXISTS(SELECT 1 FROM allowance_provider_outcomes o WHERE o.ledger_id=other.ledger_id)
 ))
BEGIN SELECT RAISE(ABORT,'ALLOWANCE_ORIGINAL_INVOICE_IN_FLIGHT'); END;

-- Void claim: approved request + grant + same seller; no device/card version.
DROP TRIGGER allowance_void_claim_source_guard;
CREATE TRIGGER allowance_void_claim_source_guard
BEFORE INSERT ON allowance_void_send_claims
WHEN NOT EXISTS (
 SELECT 1 FROM allowance_void_requests r
 JOIN allowance_void_approvals a ON a.application_id=r.application_id
 JOIN workspaces w ON w.workspace_id=r.workspace_id
 JOIN company_settings c ON c.workspace_id=r.workspace_id
 WHERE r.application_id=NEW.application_id AND r.workspace_id=NEW.workspace_id
 AND c.seller_invoice=r.seller_invoice AND r.returned_at IS NULL
 AND r.status='approved' AND r.revision=2
 AND r.environment=NEW.environment AND r.seller_invoice=NEW.seller_invoice
 AND r.allowance_fingerprint=NEW.allowance_fingerprint
 AND r.request_hash=NEW.request_hash
 AND a.workspace_id=r.workspace_id AND a.request_hash=r.request_hash
 AND a.official_snapshot_hash=NEW.official_snapshot_hash
 AND a.manager_actor_id=NEW.manager_actor_id
 AND a.manager_device_id=NEW.manager_device_id
 AND julianday(NEW.claimed_at) IS NOT NULL
 AND julianday(NEW.claimed_at)>=julianday(a.approved_at)
 AND w.status='active'
)
BEGIN SELECT RAISE(ABORT,'VOID_CLAIM_AUTH_OR_EVIDENCE_INVALID'); END;

-- An approved void that AMEGO definitively refused (e.g. past the change
-- deadline) is returned and closed, unless AMEGO already shows it voided.
DROP TRIGGER allowance_void_return_guard;
CREATE TRIGGER allowance_void_return_guard BEFORE UPDATE ON allowance_void_requests
WHEN (NEW.returned_at IS NOT OLD.returned_at OR NEW.return_ciphertext IS NOT OLD.return_ciphertext)
 AND NOT (OLD.returned_at IS NULL AND NEW.status=OLD.status
 AND NEW.returned_at IS NOT NULL AND NEW.return_ciphertext IS NOT NULL
 AND ((OLD.status='open'
   AND NOT EXISTS(SELECT 1 FROM allowance_void_approvals g WHERE g.application_id=OLD.application_id))
  OR (OLD.status='approved'
   AND NOT EXISTS(SELECT 1 FROM allowance_void_audit v WHERE v.application_id=OLD.application_id
    AND v.kind='official_void_observed_unattributed'))))
BEGIN SELECT RAISE(ABORT,'VOID_RETURN_NOT_PENDING'); END;

-- Same-number g0501 retries are idempotent (4050132 = already voided), so the
-- attempt history keeps its evidence without a fixed attempt cap.
CREATE TABLE allowance_void_send_attempts_v24 (
 application_id TEXT NOT NULL REFERENCES allowance_void_send_claims(application_id),
 attempt INTEGER NOT NULL CHECK(attempt>=1),
 started_at TEXT NOT NULL, response_received INTEGER NOT NULL DEFAULT 0 CHECK(response_received IN (0,1)),
 provider_code INTEGER, PRIMARY KEY(application_id,attempt)
);
INSERT INTO allowance_void_send_attempts_v24(application_id,attempt,started_at,response_received,provider_code)
 SELECT application_id,attempt,started_at,response_received,provider_code FROM allowance_void_send_attempts;
DROP TABLE allowance_void_send_attempts;
ALTER TABLE allowance_void_send_attempts_v24 RENAME TO allowance_void_send_attempts;
CREATE TRIGGER allowance_void_attempt_update_guard BEFORE UPDATE ON allowance_void_send_attempts
WHEN OLD.response_received<>0 OR NEW.application_id<>OLD.application_id
 OR NEW.attempt<>OLD.attempt OR NEW.started_at<>OLD.started_at OR NEW.response_received<>1
BEGIN SELECT RAISE(ABORT,'VOID_ATTEMPT_IMMUTABLE'); END;
CREATE TRIGGER allowance_void_attempt_no_delete BEFORE DELETE ON allowance_void_send_attempts
BEGIN SELECT RAISE(ABORT,'VOID_ATTEMPT_PERMANENT'); END;

-- A system return-and-close (AMEGO refused an approved request) stays a problem
-- for the company until an administrator acknowledges it. One append-only row
-- per request, shared by every machine. Manual returns never need one.
CREATE TABLE allowance_return_acknowledgements (
 operation TEXT NOT NULL CHECK(operation IN ('issue','void')),
 application_id TEXT NOT NULL,
 workspace_id TEXT NOT NULL REFERENCES workspaces(workspace_id),
 actor_id TEXT NOT NULL,
 device_id TEXT NOT NULL,
 acknowledged_at TEXT NOT NULL,
 PRIMARY KEY(operation,application_id)
);
CREATE TRIGGER allowance_return_ack_source BEFORE INSERT ON allowance_return_acknowledgements
WHEN NOT (
 (NEW.operation='issue' AND EXISTS(SELECT 1 FROM allowance_applications a
   WHERE a.application_id=NEW.application_id AND a.workspace_id=NEW.workspace_id
   AND a.status='withdrawn' AND a.actor_id='system' AND a.returned_at IS NOT NULL))
 OR (NEW.operation='void' AND EXISTS(SELECT 1 FROM allowance_void_requests r
   WHERE r.application_id=NEW.application_id AND r.workspace_id=NEW.workspace_id
   AND r.status='approved' AND r.returned_at IS NOT NULL))
)
BEGIN SELECT RAISE(ABORT,'ALLOWANCE_RETURN_ACK_SOURCE_INVALID'); END;
CREATE TRIGGER allowance_return_acknowledgements_no_update BEFORE UPDATE ON allowance_return_acknowledgements
BEGIN SELECT RAISE(ABORT,'ALLOWANCE_RETURN_ACK_PERMANENT'); END;
CREATE TRIGGER allowance_return_acknowledgements_no_delete BEFORE DELETE ON allowance_return_acknowledgements
BEGIN SELECT RAISE(ABORT,'ALLOWANCE_RETURN_ACK_PERMANENT'); END;
-- Bounded lookup of system returns that still await acknowledgement.
CREATE INDEX idx_allowance_applications_system_return ON allowance_applications(workspace_id,environment,application_id)
 WHERE status='withdrawn' AND actor_id='system' AND returned_at IS NOT NULL;
CREATE INDEX idx_allowance_void_system_return ON allowance_void_requests(workspace_id,environment,application_id)
 WHERE status='approved' AND returned_at IS NOT NULL;
