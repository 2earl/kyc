-- Verification layers (owner, 2026-11-29; CONTRACTS §26, CCR-18).
--   Layer 1: the face check (camera) only.
--   Layer 2: layer 1 and the ID card, checked automatically.
--   Layer 3: layer 2, e-Devlet documents the customer chooses, and the operator's back office.
-- A workflow has one layer; a plan offers layers and may price each one.

-- 1. The layer of a workflow. Existing workflows: those that already send work to the operator
--    (documents or managed review) are layer 3, the rest layer 2. The review settings follow
--    the layer from now on: 1 and 2 decide automatically (exceptions go to the customer's own
--    review queue), 3 always ends with the operator's back office.
ALTER TABLE workflows ADD COLUMN layer INTEGER NOT NULL DEFAULT 2 CHECK (layer IN (1, 2, 3));
UPDATE workflows SET layer = 3, review_mode = 'managed', review_policy = 'always'
  WHERE review_mode = 'managed' OR documents != '[]';
UPDATE workflows SET review_mode = 'tenant', review_policy = 'auto' WHERE layer = 2;

-- 2. The layer each completed session was verified at, for the statement (a price per layer).
ALTER TABLE usage_events ADD COLUMN layer INTEGER;

-- 3. The QR code read from an e-Devlet PDF in the person's browser, sealed like other identity
--    data: the back office opens it to check the document at its source.
ALTER TABLE document_requests ADD COLUMN qr_sealed TEXT;

-- 4. Where an endpoint's events come from: 'callback' for layers 1 and 2 (the automatic result),
--    'webhook' for layer 3 (the operator's confirmation), 'any' for endpoints made before layers.
--    A second secret lets a customer rotate without missing a delivery (both sign for 24 hours).
ALTER TABLE webhook_endpoints ADD COLUMN purpose TEXT NOT NULL DEFAULT 'any'
  CHECK (purpose IN ('any', 'callback', 'webhook'));
ALTER TABLE webhook_endpoints ADD COLUMN secret_prev_sealed TEXT;
ALTER TABLE webhook_endpoints ADD COLUMN secret_prev_until INTEGER;

-- 5. Where the person gets each catalogue document on e-Devlet (checked 2026-11-29 on
--    turkiye.gov.tr). Workflows may only ask for documents with an e-Devlet page.
UPDATE document_types SET source_url = 'https://www.turkiye.gov.tr/nvi-yerlesim-yeri-ve-diger-adres-belgesi-sorgulama'
  WHERE code = 'residence' AND source_url IS NULL;
UPDATE document_types SET source_url = 'https://www.turkiye.gov.tr/nvi-nufus-kayit-ornegi-belgesi-sorgulama'
  WHERE code = 'population_register' AND source_url IS NULL;
UPDATE document_types SET source_url = 'https://www.turkiye.gov.tr/adli-sicil-kaydi'
  WHERE code = 'criminal_record' AND source_url IS NULL;
