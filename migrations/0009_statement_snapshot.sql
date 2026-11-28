-- Statement export (WP-58): a final statement names the operator and the customer as they were
-- when it was finalised, so a later change of address or name does not rewrite old statements.
ALTER TABLE statements ADD COLUMN legal_entity_version INTEGER;
ALTER TABLE statements ADD COLUMN customer_name TEXT;
