-- CCR-12: customers are login organizations; staff and customer roles live in login.
-- CCR-13: plans offered to customers, invitations, self-service sign-up, payments.
-- Additive only: the code live during the deploy still reads tenant_clients, tenant_members and
-- staff_members; a later migration drops them.

-- A customer's login service account that may only make sandbox sessions.
CREATE TABLE sandbox_service_accounts (
  service_account_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  created_at INTEGER NOT NULL);
CREATE INDEX sandbox_sa_tenant ON sandbox_service_accounts (tenant_id);

-- How the customer came, and the processing agreement accepted online at sign-up.
ALTER TABLE tenants ADD COLUMN source TEXT NOT NULL DEFAULT 'staff'
  CHECK (source IN ('staff','invitation','signup'));
ALTER TABLE tenants ADD COLUMN dpa_version TEXT;
ALTER TABLE tenants ADD COLUMN dpa_accepted_by TEXT;

-- Plans a customer may choose by itself (sign-up, invitation, change of plan). Private plans
-- are set by staff only.
ALTER TABLE plans ADD COLUMN public INTEGER NOT NULL DEFAULT 0;
ALTER TABLE plans ADD COLUMN description TEXT;

-- Subscriptions: paid by the customer through a payment provider ('self'), or free ('free').
-- 'pending' waits for the first payment. SQLite cannot alter a CHECK, so rebuild.
CREATE TABLE subscriptions_v2 (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), plan_id TEXT NOT NULL REFERENCES plans(id),
  status TEXT NOT NULL CHECK (status IN ('active','ended','pending')),
  quota_mode TEXT NOT NULL CHECK (quota_mode IN ('hard','overage')),
  billing TEXT NOT NULL CHECK (billing IN ('invoice','internal','free','self')),
  started_at INTEGER NOT NULL, ended_at INTEGER,
  payment_provider TEXT, payment_ref TEXT,
  payment_status TEXT NOT NULL DEFAULT 'none'
    CHECK (payment_status IN ('none','pending','active','past_due','cancelled')),
  current_period_end INTEGER);
INSERT INTO subscriptions_v2 (id, tenant_id, plan_id, status, quota_mode, billing, started_at, ended_at)
  SELECT id, tenant_id, plan_id, status, quota_mode, billing, started_at, ended_at FROM subscriptions;
DROP TABLE subscriptions;
ALTER TABLE subscriptions_v2 RENAME TO subscriptions;
CREATE UNIQUE INDEX subscriptions_active ON subscriptions (tenant_id) WHERE status = 'active';
CREATE INDEX subscriptions_ref ON subscriptions (payment_provider, payment_ref);

-- An invitation to become a customer: the person signs in with the invited address, names
-- nothing new (the company name is set here), picks a plan and accepts the agreement.
CREATE TABLE invitations (
  id TEXT PRIMARY KEY, email TEXT NOT NULL, company_name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('external','internal')),
  plan_id TEXT REFERENCES plans(id), token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('pending','accepted','revoked')),
  invited_by TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  sent_at INTEGER, accepted_at INTEGER, tenant_id TEXT);
CREATE INDEX invitations_status ON invitations (status, created_at);

-- One payment attempt for a paid plan: development (no money), PayPal sandbox or PayPal live.
CREATE TABLE checkouts (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), plan_id TEXT NOT NULL,
  subscription_id TEXT NOT NULL, provider TEXT NOT NULL CHECK (provider IN ('dev','paypal')),
  environment TEXT NOT NULL CHECK (environment IN ('dev','sandbox','live')),
  provider_ref TEXT, status TEXT NOT NULL CHECK (status IN ('open','paid','failed','cancelled')),
  amount_minor INTEGER NOT NULL, currency TEXT NOT NULL,
  created_by TEXT NOT NULL, created_at INTEGER NOT NULL, completed_at INTEGER);
CREATE INDEX checkouts_tenant ON checkouts (tenant_id, created_at);
CREATE INDEX checkouts_ref ON checkouts (provider, provider_ref);

-- A KYC plan's billing plan at PayPal, per environment (made on first use).
CREATE TABLE payment_plans (
  plan_id TEXT NOT NULL, environment TEXT NOT NULL, provider_plan_id TEXT NOT NULL,
  created_at INTEGER NOT NULL, PRIMARY KEY (plan_id, environment));

-- Provider notifications already handled (PayPal retries webhooks).
CREATE TABLE payment_events (
  id TEXT PRIMARY KEY, provider TEXT NOT NULL, type TEXT NOT NULL, at INTEGER NOT NULL);
