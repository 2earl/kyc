-- Initiation & Go-Live Readiness (Admin → Initiation): tracks regulatory, legal, corporate,
-- payment, and technical prerequisites plus encrypted compliance documents before publishing live.
CREATE TABLE initiation_steps (
  step_key TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'completed', 'waived')),
  reference_no TEXT,
  notes TEXT,
  attested_by TEXT,
  attested_at INTEGER,
  expires_at INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE TABLE initiation_documents (
  id TEXT PRIMARY KEY,
  step_key TEXT NOT NULL,
  doc_kind TEXT NOT NULL,
  title TEXT NOT NULL,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  registered_no TEXT,
  issued_at INTEGER,
  uploaded_by TEXT NOT NULL,
  uploaded_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE INDEX initiation_docs_step ON initiation_documents (step_key, deleted_at, uploaded_at);
