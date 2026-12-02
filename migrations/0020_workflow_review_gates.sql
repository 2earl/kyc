-- Configurable between-layer own-team review gates and own-review opt-out ("leave things to us").
ALTER TABLE workflows ADD COLUMN review_gates TEXT NOT NULL DEFAULT '[]';
ALTER TABLE workflows ADD COLUMN own_review INTEGER NOT NULL DEFAULT 1;
ALTER TABLE sessions ADD COLUMN review_gate INTEGER;
