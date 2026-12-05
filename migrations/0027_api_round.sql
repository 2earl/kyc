-- API round (CONTRACTS §45–§49, 2026-12-05).

-- §45 Reviews through the API: who decided (a person, or a service account with the
-- customer's own reviewer reference) and through which client.
ALTER TABLE reviews ADD COLUMN reviewer_kind TEXT NOT NULL DEFAULT 'user';
ALTER TABLE reviews ADD COLUMN reviewer_ref TEXT;
ALTER TABLE reviews ADD COLUMN via_client TEXT;

-- §47 When a session last changed, for `updated_since`. Kept by triggers, so no code path
-- that changes a session can forget it. The inner update touches only `updated_at`, which
-- is not in the trigger's column list, so it does not fire again.
ALTER TABLE sessions ADD COLUMN updated_at INTEGER;
UPDATE sessions SET updated_at = COALESCE(purged_at, completed_at, created_at);
CREATE INDEX sessions_updated ON sessions (tenant_id, updated_at);
CREATE TRIGGER sessions_touch_insert AFTER INSERT ON sessions WHEN NEW.updated_at IS NULL
BEGIN
  UPDATE sessions SET updated_at = NEW.created_at WHERE id = NEW.id;
END;
CREATE TRIGGER sessions_touch AFTER UPDATE OF state, decision, reviewed, attestation, completed_at,
  purged_at, review_gate, assurance_level ON sessions
BEGIN
  UPDATE sessions SET updated_at = MAX(unixepoch(), COALESCE(NEW.updated_at, 0)) WHERE id = NEW.id;
END;

-- §48 The person was erased on request (DELETE /v1/subjects/:ref): no longer "verified".
ALTER TABLE sessions ADD COLUMN erased INTEGER NOT NULL DEFAULT 0;

-- §46 Every event, whether or not an endpoint listens, for GET /v1/events. `seq` is the cursor:
-- it only grows, in commit order.
CREATE TABLE events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  tenant_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  type TEXT NOT NULL,
  mode TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX events_tenant ON events (tenant_id, seq);
CREATE INDEX events_created ON events (created_at);
ALTER TABLE webhook_deliveries ADD COLUMN event_id TEXT;

-- §49 Idempotency on more routes: the stored answer's status.
ALTER TABLE idempotency ADD COLUMN status INTEGER NOT NULL DEFAULT 201;
CREATE INDEX idempotency_created ON idempotency (created_at);
