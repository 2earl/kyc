-- CCR-25: an image already sent in another session of the same customer is looked up by its
-- SHA-256 (the hash of the plaintext, computed by the server on upload).
CREATE INDEX evidence_hash ON evidence (tenant_id, sha256);
