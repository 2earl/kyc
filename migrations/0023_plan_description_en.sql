-- CONTRACTS §38 (2026-12-05). A plan's description in each language: `description` is Turkish
-- (the default language), `description_en` English. The catalogue's descriptions held both in
-- one string, so the sign-up cards showed both at once; they are split here.
ALTER TABLE plans ADD COLUMN description_en TEXT;

UPDATE plans SET
  description = 'Kurmak ve denemek için: ayda 25 doğrulama, kendi ekibinizin incelemesi.',
  description_en = 'To set up and try: 25 verifications a month, reviewed by your own team.'
WHERE id = 'pln_01kyc0catalog0deneme000000';

UPDATE plans SET
  description = 'Ayda 300 doğrulama dahil, fazlası 0,20 €; ikametgâh ve nüfus kayıt belgesi. PayPal ile ödenir.',
  description_en = '300 verifications a month included, then €0.20 each; residence and population register documents. Paid by PayPal.'
WHERE id = 'pln_01kyc0catalog0baslangic000';

UPDATE plans SET
  description = 'Ayda 1.500 doğrulama dahil, fazlası 0,14 €; işletmecinin arka ofisi incelemesi (0,50 €). PayPal ile ödenir.',
  description_en = '1,500 verifications a month included, then €0.14 each; review by the operator''s back office (€0.50). Paid by PayPal.'
WHERE id = 'pln_01kyc0catalog0isletme00000';

UPDATE plans SET
  description = 'Bankalar ve finans kuruluşları için; adli sicil kaydı yalnız uyumluluk onayıyla.',
  description_en = 'For banks and financial firms; criminal records only with compliance approval.'
WHERE id = 'pln_01kyc0catalog0kurumsal0000';

UPDATE plans SET
  description = 'Avro ile faturalanan müşteriler için, PayPal ile ödenir: ayda 1.500 doğrulama dahil, fazlası 0,20 €.',
  description_en = 'For customers billed in euros, paid by PayPal: 1,500 verifications a month included, then €0.20 each.'
WHERE id = 'pln_01kyc0catalog0business0eur';
