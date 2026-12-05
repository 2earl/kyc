-- CONTRACTS §41 (2026-12-05). A session's timeline reads its audit lines and webhook deliveries.
CREATE INDEX IF NOT EXISTS audit_target ON audit_log (tenant_id, target);
CREATE INDEX IF NOT EXISTS webhook_deliveries_session ON webhook_deliveries (tenant_id, session_id);
