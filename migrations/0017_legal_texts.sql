-- CCR-26: the agreement, the privacy notice and the consent sentences as versioned texts the
-- operator writes in Admin → Legal texts. One draft per text (version 'draft'); a published
-- version never changes. Until a text is published the built-in one (src/legal-builtin.ts)
-- is in force. `sha256` is the hash of the published titles and bodies: proof of what was shown.
CREATE TABLE legal_texts (
  doc TEXT NOT NULL CHECK (doc IN ('agreement','privacy_notice','consent_face','consent_card','consent_document')),
  version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','published')),
  title_tr TEXT NOT NULL DEFAULT '',
  title_en TEXT NOT NULL DEFAULT '',
  body_tr TEXT NOT NULL,
  body_en TEXT NOT NULL,
  note TEXT,
  -- agreement only: whether customers must accept this version, and by when (seconds)
  reaccept TEXT NOT NULL DEFAULT 'none' CHECK (reaccept IN ('none','notify','block')),
  accept_by INTEGER,
  sha256 TEXT,
  updated_by TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  published_at INTEGER,
  PRIMARY KEY (doc, version)
);
CREATE INDEX legal_texts_current ON legal_texts (doc, status, published_at);
