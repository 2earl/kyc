-- Back-office quality (WP-57): a share of decided documents is checked again, blind, by a lead.
-- Only the second answer and whether it agrees are stored; the first is in document_requests.
CREATE TABLE IF NOT EXISTS quality_samples (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(id),
  document_request_id TEXT NOT NULL,
  first_by TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','cancelled')),
  second_by TEXT,
  second_outcome TEXT,
  agrees INTEGER,
  created_at INTEGER NOT NULL,
  done_at INTEGER
);
CREATE INDEX IF NOT EXISTS quality_samples_open ON quality_samples (status, created_at);
