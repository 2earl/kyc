-- PayPal first (owner, 2026-11-28): "paypal can be used, we can add more payment methods later,
-- paypal with sandbox for starter".
--
-- 1. A subscription paid with test money (development mode: the built-in test checkout or PayPal
--    sandbox) is marked; it never runs live verifications (CONTRACTS §22).
ALTER TABLE subscriptions ADD COLUMN test_payment INTEGER NOT NULL DEFAULT 0;

-- 2. PayPal does not take the Turkish lira, so the plans customers choose themselves are priced
--    in euros. Only plans nobody subscribed to yet change; one that is in use keeps its terms.
UPDATE plans SET currency = 'EUR', monthly_fee_minor = 4900,
  prices = '{"session":20,"managed_review":0,"documents":{"residence":80,"population_register":80}}',
  description = 'Ayda 300 doğrulama dahil, fazlası 0,20 €; ikametgâh ve nüfus kayıt belgesi. PayPal ile ödenir. 300 verifications a month included, then €0.20 each; residence and population register documents. Paid by PayPal.'
WHERE id = 'pln_01kyc0catalog0baslangic000'
  AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.plan_id = plans.id);

UPDATE plans SET currency = 'EUR', monthly_fee_minor = 19900,
  prices = '{"session":14,"managed_review":50,"documents":{"residence":60,"population_register":60}}',
  description = 'Ayda 1.500 doğrulama dahil, fazlası 0,14 €; işletmecinin arka ofisi incelemesi (0,50 €). PayPal ile ödenir. 1,500 verifications a month included, then €0.14 each; review by the operator''s back office (€0.50). Paid by PayPal.'
WHERE id = 'pln_01kyc0catalog0isletme00000'
  AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.plan_id = plans.id);

-- İşletme is now the euro plan; the separate euro copy goes out of the catalogue.
UPDATE plans SET public = 0, status = 'retired'
WHERE id = 'pln_01kyc0catalog0business0eur'
  AND NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.plan_id = plans.id);
