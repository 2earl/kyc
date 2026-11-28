-- Bank transfers for currencies PayPal does not take (TRY), confirmed by staff, and the first
-- plan catalogue (owner, 2026-11-28: decide prices; a change is a new version, ADMIN §7).

CREATE TABLE checkouts_v2 (
  id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id), plan_id TEXT NOT NULL,
  subscription_id TEXT NOT NULL, provider TEXT NOT NULL CHECK (provider IN ('dev','paypal','transfer')),
  environment TEXT NOT NULL CHECK (environment IN ('dev','sandbox','live')),
  provider_ref TEXT, status TEXT NOT NULL CHECK (status IN ('open','paid','failed','cancelled')),
  amount_minor INTEGER NOT NULL, currency TEXT NOT NULL,
  created_by TEXT NOT NULL, created_at INTEGER NOT NULL, completed_at INTEGER, settled_by TEXT);
INSERT INTO checkouts_v2 (id, tenant_id, plan_id, subscription_id, provider, environment, provider_ref, status, amount_minor, currency, created_by, created_at, completed_at)
  SELECT id, tenant_id, plan_id, subscription_id, provider, environment, provider_ref, status, amount_minor, currency, created_by, created_at, completed_at FROM checkouts;
DROP TABLE checkouts;
ALTER TABLE checkouts_v2 RENAME TO checkouts;
CREATE INDEX checkouts_tenant ON checkouts (tenant_id, created_at);
CREATE INDEX checkouts_ref ON checkouts (provider, provider_ref);
CREATE INDEX checkouts_open ON checkouts (status, provider, created_at);

-- Starting catalogue. Amounts in minor units, VAT excluded. Public plans can be chosen by
-- customers; 'kurumsal' is assigned by staff after a conversation.
INSERT INTO plans (id, code, version, name, currency, monthly_fee_minor, included_sessions, prices, features, status, created_at, public, description) VALUES
  ('pln_01kyc0catalog0deneme000000', 'deneme', 1, 'Deneme', 'TRY', 0, 25,
   '{"session":0,"managed_review":0,"documents":{}}',
   '{"max_level":"AL1","review_modes":["tenant"],"documents":[],"sensitive_documents":false,"sla_hours":24,"seats":2}',
   'active', 1795881600, 1,
   'Kurmak ve denemek için: ayda 25 doğrulama, kendi ekibinizin incelemesi. To set up and try: 25 verifications a month, reviewed by your own team.'),
  ('pln_01kyc0catalog0baslangic000', 'baslangic', 1, 'Başlangıç', 'TRY', 250000, 300,
   '{"session":1000,"managed_review":0,"documents":{"residence":4000,"population_register":4000}}',
   '{"max_level":"AL1","review_modes":["auto","tenant"],"documents":["residence","population_register"],"sensitive_documents":false,"sla_hours":8,"seats":5}',
   'active', 1795881600, 1,
   'Ayda 300 doğrulama dahil, fazlası 10 ₺; ikametgâh ve nüfus kayıt belgesi. 300 verifications a month included, then ₺10 each; residence and population register documents.'),
  ('pln_01kyc0catalog0isletme00000', 'isletme', 1, 'İşletme', 'TRY', 1000000, 1500,
   '{"session":700,"managed_review":2500,"documents":{"residence":3000,"population_register":3000}}',
   '{"max_level":"AL1","review_modes":["auto","tenant","managed"],"documents":["residence","population_register"],"sensitive_documents":false,"sla_hours":4,"seats":20,"max_open_tasks":500}',
   'active', 1795881600, 1,
   'Ayda 1.500 doğrulama dahil, fazlası 7 ₺; işletmecinin arka ofisi incelemesi (25 ₺). 1,500 verifications a month included, then ₺7 each; review by the operator''s back office (₺25).'),
  ('pln_01kyc0catalog0business0eur', 'business-eur', 1, 'Business (EUR)', 'EUR', 29000, 1500,
   '{"session":20,"managed_review":70,"documents":{"residence":90,"population_register":90}}',
   '{"max_level":"AL1","review_modes":["auto","tenant","managed"],"documents":["residence","population_register"],"sensitive_documents":false,"sla_hours":4,"seats":20,"max_open_tasks":500}',
   'active', 1795881600, 1,
   'For customers billed in euros, paid by PayPal: 1,500 verifications a month included, then €0.20 each.'),
  ('pln_01kyc0catalog0kurumsal0000', 'kurumsal', 1, 'Kurumsal', 'TRY', 3500000, 6000,
   '{"session":500,"managed_review":2000,"documents":{"residence":2500,"population_register":2500,"criminal_record":6000}}',
   '{"max_level":"AL1","review_modes":["auto","tenant","managed"],"documents":["residence","population_register","criminal_record"],"sensitive_documents":true,"sla_hours":2,"seats":100,"max_open_tasks":2000}',
   'active', 1795881600, 0,
   'Bankalar ve finans kuruluşları için; adli sicil kaydı yalnız uyumluluk onayıyla. For banks and financial firms; criminal records only with compliance approval.');
