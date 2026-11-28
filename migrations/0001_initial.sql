-- CONTRACTS.md section 9, verbatim.
CREATE TABLE tenants (
  id TEXT PRIMARY KEY, display_name TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('pending','active','suspended')),
  allowed_origins TEXT NOT NULL DEFAULT '[]', key_version INTEGER NOT NULL DEFAULT 1,
  dpa_signed_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);

CREATE TABLE workflows (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), name TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0, required_level TEXT NOT NULL DEFAULT 'AL1',
  review_policy TEXT NOT NULL DEFAULT 'always' CHECK (review_policy IN ('always','auto')),
  retention TEXT NOT NULL DEFAULT 'standard' CHECK (retention IN ('standard','short','zero')),
  four_eyes INTEGER NOT NULL DEFAULT 0, min_age INTEGER NOT NULL DEFAULT 18,
  policy TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), workflow_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('live','sandbox')), subject_ref TEXT NOT NULL,
  state TEXT NOT NULL, locale TEXT NOT NULL, return_url TEXT, metadata TEXT NOT NULL DEFAULT '{}',
  expect_sealed TEXT, identity_sealed TEXT, tckn_hash TEXT,
  decision TEXT, assurance_level TEXT, reviewed INTEGER NOT NULL DEFAULT 0, attestation TEXT,
  wrapped_key TEXT, link_token_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, completed_at INTEGER, purge_at INTEGER, purged_at INTEGER);
CREATE INDEX sessions_subject ON sessions (tenant_id, subject_ref, created_at);
CREATE INDEX sessions_state ON sessions (tenant_id, state, created_at);
CREATE INDEX sessions_person ON sessions (tenant_id, tckn_hash);
CREATE INDEX sessions_purge ON sessions (purge_at) WHERE purged_at IS NULL;

CREATE TABLE checks (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, session_id TEXT NOT NULL REFERENCES sessions(id),
  kind TEXT NOT NULL, status TEXT NOT NULL, source TEXT NOT NULL, score REAL,
  reasons TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL);
CREATE INDEX checks_session ON checks (tenant_id, session_id);

CREATE TABLE evidence (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, session_id TEXT NOT NULL REFERENCES sessions(id),
  kind TEXT NOT NULL, challenge_id TEXT, sha256 TEXT NOT NULL, bytes INTEGER NOT NULL,
  created_at INTEGER NOT NULL, deleted_at INTEGER);
CREATE INDEX evidence_session ON evidence (tenant_id, session_id);

CREATE TABLE consents (
  session_id TEXT PRIMARY KEY REFERENCES sessions(id), tenant_id TEXT NOT NULL,
  accepted INTEGER NOT NULL, notice_version TEXT NOT NULL, consent_version TEXT NOT NULL, at INTEGER NOT NULL);

CREATE TABLE reviews (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, session_id TEXT NOT NULL REFERENCES sessions(id),
  reviewer_id TEXT NOT NULL, outcome TEXT NOT NULL CHECK (outcome IN ('approved','declined','retry')),
  reason TEXT, note_sealed TEXT, created_at INTEGER NOT NULL);
CREATE INDEX reviews_session ON reviews (tenant_id, session_id);

CREATE TABLE audit_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, tenant_id TEXT NOT NULL, at INTEGER NOT NULL,
  actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}',
  prev_hash TEXT NOT NULL, hash TEXT NOT NULL);
CREATE INDEX audit_tenant ON audit_log (tenant_id, at);

CREATE TABLE webhook_endpoints (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, url TEXT NOT NULL, secret_sealed TEXT NOT NULL,
  events TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', created_at INTEGER NOT NULL);
CREATE TABLE webhook_deliveries (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, endpoint_id TEXT NOT NULL, session_id TEXT NOT NULL,
  type TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL,
  response_code INTEGER, next_attempt_at INTEGER, created_at INTEGER NOT NULL);
CREATE INDEX deliveries_due ON webhook_deliveries (status, next_attempt_at);

CREATE TABLE usage_events (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, session_id TEXT NOT NULL, mode TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('session_completed','review_performed')), at INTEGER NOT NULL);
CREATE INDEX usage_month ON usage_events (tenant_id, at);

CREATE TABLE signing_keys (
  kid TEXT PRIMARY KEY, public_jwk TEXT NOT NULL, private_sealed TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active','retiring','retired')), created_at INTEGER NOT NULL);

CREATE TABLE idempotency (
  tenant_id TEXT NOT NULL, key TEXT NOT NULL, request_hash TEXT NOT NULL, response TEXT NOT NULL,
  created_at INTEGER NOT NULL, PRIMARY KEY (tenant_id, key));
