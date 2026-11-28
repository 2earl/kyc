-- Browser sessions for the console (WP-52). The cookie holds a random token; only its SHA-256
-- is stored, so a copy of this table cannot be replayed. The login access token is not kept:
-- the console never calls anything with it.
CREATE TABLE IF NOT EXISTS console_sessions (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  area TEXT NOT NULL CHECK (area IN ('staff','tenant')),
  csrf TEXT NOT NULL,
  aal2_at INTEGER,           -- when login last verified a second factor, unix seconds
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS console_sessions_user ON console_sessions (user_id);
CREATE INDEX IF NOT EXISTS console_sessions_expiry ON console_sessions (expires_at);
