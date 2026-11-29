-- How ID card readings end (CCR-22, CONTRACTS §30): anonymous counts per UTC day and model.
-- An outcome is a fixed code such as accepted, retry_mrz_doc_mrz_check_digit or
-- unavailable_card_reader_http_400; nothing about a session, a customer or a person.
CREATE TABLE card_reads (
  day TEXT NOT NULL,
  model TEXT NOT NULL,
  outcome TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, model, outcome)
);
