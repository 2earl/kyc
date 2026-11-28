-- CCR-3 (docs/ADMIN.md): operator settings, staff, plans, subscriptions, statements,
-- supplementary documents and back-office tasks.

ALTER TABLE tenants ADD COLUMN kind TEXT NOT NULL DEFAULT 'external' CHECK (kind IN ('external','internal'));
ALTER TABLE tenants ADD COLUMN sensitive_documents_approved_at INTEGER;
ALTER TABLE tenants ADD COLUMN sensitive_documents_basis TEXT;

ALTER TABLE workflows ADD COLUMN review_mode TEXT NOT NULL DEFAULT 'tenant' CHECK (review_mode IN ('auto','tenant','managed'));
ALTER TABLE workflows ADD COLUMN documents TEXT NOT NULL DEFAULT '[]';
UPDATE workflows SET review_mode = 'auto' WHERE review_policy = 'auto';

-- Versioned: a change is a new row. Consent records and statements refer to what was true then.
CREATE TABLE platform_settings (
  key TEXT NOT NULL, version INTEGER NOT NULL, value TEXT NOT NULL,
  set_by TEXT NOT NULL, set_at INTEGER NOT NULL,
  PRIMARY KEY (key, version));

CREATE TABLE staff_members (
  user_id TEXT PRIMARY KEY, roles TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);

-- A plan version is immutable once active. Amounts are minor units (kuruş).
CREATE TABLE plans (
  id TEXT PRIMARY KEY, code TEXT NOT NULL, version INTEGER NOT NULL, name TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'TRY', monthly_fee_minor INTEGER NOT NULL,
  included_sessions INTEGER NOT NULL, prices TEXT NOT NULL, features TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','retired')),
  created_at INTEGER NOT NULL,
  UNIQUE (code, version));

CREATE TABLE subscriptions (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), plan_id TEXT NOT NULL REFERENCES plans(id),
  status TEXT NOT NULL CHECK (status IN ('active','ended')),
  quota_mode TEXT NOT NULL CHECK (quota_mode IN ('hard','overage')),
  billing TEXT NOT NULL CHECK (billing IN ('invoice','internal')),
  started_at INTEGER NOT NULL, ended_at INTEGER);
CREATE UNIQUE INDEX subscriptions_active ON subscriptions (tenant_id) WHERE status = 'active';

CREATE TABLE statements (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), period TEXT NOT NULL,
  plan_id TEXT NOT NULL, currency TEXT NOT NULL, billing TEXT NOT NULL, lines TEXT NOT NULL,
  total_minor INTEGER NOT NULL, status TEXT NOT NULL CHECK (status IN ('draft','final')),
  created_at INTEGER NOT NULL, finalised_at INTEGER,
  UNIQUE (tenant_id, period));

-- The catalogue is data: the admin adds a document type without a deploy.
CREATE TABLE document_types (
  code TEXT PRIMARY KEY, name_tr TEXT NOT NULL, name_en TEXT NOT NULL, source_url TEXT,
  sensitive INTEGER NOT NULL DEFAULT 0, max_age_days INTEGER NOT NULL DEFAULT 30,
  finding TEXT NOT NULL DEFAULT 'none' CHECK (finding IN ('none','address','record_present')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','retired')),
  created_at INTEGER NOT NULL);
INSERT INTO document_types (code, name_tr, name_en, sensitive, max_age_days, finding, created_at) VALUES
  ('residence', 'Yerleşim Yeri (İkametgâh) Belgesi', 'Certificate of residence', 0, 30, 'address', 0),
  ('population_register', 'Nüfus Kayıt Örneği', 'Population register extract', 0, 30, 'none', 0),
  ('criminal_record', 'Adli Sicil Kaydı', 'Criminal record certificate', 1, 30, 'record_present', 0);

CREATE TABLE document_requests (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, session_id TEXT NOT NULL REFERENCES sessions(id),
  type TEXT NOT NULL REFERENCES document_types(code),
  status TEXT NOT NULL CHECK (status IN ('uploaded','verified','rejected','unusable')),
  evidence_id TEXT, consent_version TEXT, finding_sealed TEXT, outcome_reason TEXT,
  decided_by TEXT, decided_at INTEGER, created_at INTEGER NOT NULL,
  UNIQUE (session_id, type));
CREATE INDEX document_requests_session ON document_requests (tenant_id, session_id);

CREATE TABLE backoffice_tasks (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, session_id TEXT NOT NULL REFERENCES sessions(id),
  kind TEXT NOT NULL CHECK (kind IN ('document','identity_review')),
  document_request_id TEXT, sensitive INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','cancelled')),
  claimed_by TEXT, claimed_until INTEGER, proposal TEXT, proposed_by TEXT,
  due_at INTEGER NOT NULL, created_at INTEGER NOT NULL, done_at INTEGER);
CREATE INDEX backoffice_queue ON backoffice_tasks (status, due_at);
CREATE INDEX backoffice_session ON backoffice_tasks (session_id);

-- usage_events: more kinds and the item they refer to. SQLite cannot alter a CHECK, so rebuild.
CREATE TABLE usage_events_v2 (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, session_id TEXT NOT NULL, mode TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('session_completed','review_performed','managed_review','document_verified')),
  item TEXT, at INTEGER NOT NULL);
INSERT INTO usage_events_v2 (id, tenant_id, session_id, mode, kind, at)
  SELECT id, tenant_id, session_id, mode, kind, at FROM usage_events;
DROP TABLE usage_events;
ALTER TABLE usage_events_v2 RENAME TO usage_events;
CREATE INDEX usage_month ON usage_events (tenant_id, at);
