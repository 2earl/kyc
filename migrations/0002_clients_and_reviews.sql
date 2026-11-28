-- Additive to CONTRACTS section 9 (see docs/STATUS.md, contract change requests CCR-1, CCR-2).

-- CCR-1: login's validated token carries a client id, not an organization. A staff-managed map
-- from OAuth client to tenant says whose data a token may touch.
CREATE TABLE tenant_clients (
  client_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  sandbox INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX tenant_clients_tenant ON tenant_clients (tenant_id);

-- CCR-2: people who may review, by login user id, until console sign-in (WP-07 OIDC) exists.
CREATE TABLE tenant_members (
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  user_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','admin','reviewer','developer','auditor')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, user_id)
);
