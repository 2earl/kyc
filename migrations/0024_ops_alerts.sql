-- WP-28 / CONTRACTS §39 (2026-12-05). The alerts the service raised about itself and that are
-- still active, so each one is announced once when it starts and once when it ends.
CREATE TABLE ops_alerts (
  code TEXT PRIMARY KEY,
  value REAL NOT NULL,
  threshold REAL NOT NULL,
  since INTEGER NOT NULL,
  checked_at INTEGER NOT NULL
);
