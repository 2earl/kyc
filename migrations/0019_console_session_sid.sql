-- OIDC Back-Channel Logout 1.0: store login session id (sid) on console sessions.
ALTER TABLE console_sessions ADD COLUMN sid TEXT;
CREATE INDEX IF NOT EXISTS console_sessions_user_sid ON console_sessions (user_id, sid);
