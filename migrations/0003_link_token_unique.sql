-- A capture link must resolve to exactly one session.
CREATE UNIQUE INDEX IF NOT EXISTS sessions_link_token_hash ON sessions (link_token_hash);
