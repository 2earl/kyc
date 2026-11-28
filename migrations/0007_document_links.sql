-- Follow-up link for documents (WP-56): a person who could not upload an e-Devlet PDF during the
-- capture comes back later with only this link. One live link per session; the hash is stored.
CREATE TABLE IF NOT EXISTS document_links (
  session_id TEXT PRIMARY KEY REFERENCES sessions(id),
  tenant_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS document_links_expiry ON document_links (expires_at);
