-- Fixed-window counters for abuse limits and the free-plan budget guard. Keys hold hashes, never
-- raw addresses. Rows older than two days are deleted by the cron.
CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT NOT NULL,
  window INTEGER NOT NULL,
  n INTEGER NOT NULL,
  at INTEGER NOT NULL, -- window start, unix seconds
  PRIMARY KEY (key, window)
);
