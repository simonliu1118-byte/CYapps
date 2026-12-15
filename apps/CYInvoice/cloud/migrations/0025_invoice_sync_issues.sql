-- Each original attempt is reported idempotently. Only unresolved rows hold encrypted f0401.
CREATE TABLE unknown_issue_requests (
  workspace_id TEXT NOT NULL,
  environment TEXT NOT NULL CHECK(environment IN ('test','production')),
  device_id TEXT NOT NULL REFERENCES devices(device_id),
  record_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('processing','problem','repair','opened','failed')),
  payload TEXT,
  last_sent INTEGER,
  query_only INTEGER NOT NULL DEFAULT 0,
  next_check INTEGER,
  invoice_number TEXT,
  code INTEGER,
  reason TEXT,
  PRIMARY KEY(workspace_id,environment,device_id,record_id)
);
CREATE INDEX unknown_issue_due ON unknown_issue_requests(workspace_id,next_check) WHERE next_check IS NOT NULL;
CREATE INDEX unknown_issue_open ON unknown_issue_requests(workspace_id,environment,device_id,record_id) WHERE next_check IS NOT NULL OR state='repair';

CREATE TABLE invoice_repair_issues (
  workspace_id TEXT NOT NULL,
  environment TEXT NOT NULL CHECK(environment IN ('test','production')),
  device_id TEXT NOT NULL REFERENCES devices(device_id),
  kind TEXT NOT NULL CHECK(kind IN ('remote_not_found','ambiguous_match','reconciliation_failed')),
  invoice_number TEXT NOT NULL,
  order_id TEXT NOT NULL,
  created_utc TEXT NOT NULL,
  PRIMARY KEY(workspace_id,environment,device_id,kind,invoice_number,order_id)
);
