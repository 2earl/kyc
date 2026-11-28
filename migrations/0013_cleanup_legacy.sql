-- Clean-up (owner, 2026-11-28: "clear the old records from kyc, so that the system will stay
-- clean"). Customers are login organizations and roles live in login (CCR-12), so:

-- 1. The tables that held KYC's own people and API clients go. Nothing reads them since CCR-12
--    (0010 kept them only for the code live during that deploy).
DROP TABLE IF EXISTS tenant_members;
DROP TABLE IF EXISTS tenant_clients;
DROP TABLE IF EXISTS staff_members;

-- 2. Customers made before customers were organizations (an ID without `org_`). They have no
--    members and can never be signed in to again. Only those with no verification session and
--    no statement are removed: anything with records a customer or an auditor may ask about
--    stays. Their audit chain goes with them; the platform chain is not touched.
DELETE FROM idempotency WHERE tenant_id IN (SELECT id FROM tenants
  WHERE id NOT LIKE 'org\_%' ESCAPE '\'
    AND id NOT IN (SELECT tenant_id FROM sessions)
    AND id NOT IN (SELECT tenant_id FROM statements));
DELETE FROM usage_events WHERE tenant_id IN (SELECT id FROM tenants
  WHERE id NOT LIKE 'org\_%' ESCAPE '\'
    AND id NOT IN (SELECT tenant_id FROM sessions)
    AND id NOT IN (SELECT tenant_id FROM statements));
DELETE FROM webhook_deliveries WHERE tenant_id IN (SELECT id FROM tenants
  WHERE id NOT LIKE 'org\_%' ESCAPE '\'
    AND id NOT IN (SELECT tenant_id FROM sessions)
    AND id NOT IN (SELECT tenant_id FROM statements));
DELETE FROM webhook_endpoints WHERE tenant_id IN (SELECT id FROM tenants
  WHERE id NOT LIKE 'org\_%' ESCAPE '\'
    AND id NOT IN (SELECT tenant_id FROM sessions)
    AND id NOT IN (SELECT tenant_id FROM statements));
DELETE FROM sandbox_service_accounts WHERE tenant_id IN (SELECT id FROM tenants
  WHERE id NOT LIKE 'org\_%' ESCAPE '\'
    AND id NOT IN (SELECT tenant_id FROM sessions)
    AND id NOT IN (SELECT tenant_id FROM statements));
DELETE FROM checkouts WHERE tenant_id IN (SELECT id FROM tenants
  WHERE id NOT LIKE 'org\_%' ESCAPE '\'
    AND id NOT IN (SELECT tenant_id FROM sessions)
    AND id NOT IN (SELECT tenant_id FROM statements));
DELETE FROM subscriptions WHERE tenant_id IN (SELECT id FROM tenants
  WHERE id NOT LIKE 'org\_%' ESCAPE '\'
    AND id NOT IN (SELECT tenant_id FROM sessions)
    AND id NOT IN (SELECT tenant_id FROM statements));
DELETE FROM workflows WHERE tenant_id IN (SELECT id FROM tenants
  WHERE id NOT LIKE 'org\_%' ESCAPE '\'
    AND id NOT IN (SELECT tenant_id FROM sessions)
    AND id NOT IN (SELECT tenant_id FROM statements));
UPDATE invitations SET tenant_id = NULL WHERE tenant_id IN (SELECT id FROM tenants
  WHERE id NOT LIKE 'org\_%' ESCAPE '\'
    AND id NOT IN (SELECT tenant_id FROM sessions)
    AND id NOT IN (SELECT tenant_id FROM statements));
DELETE FROM audit_log WHERE tenant_id IN (SELECT id FROM tenants
  WHERE id NOT LIKE 'org\_%' ESCAPE '\'
    AND id NOT IN (SELECT tenant_id FROM sessions)
    AND id NOT IN (SELECT tenant_id FROM statements));
DELETE FROM tenants
WHERE id NOT LIKE 'org\_%' ESCAPE '\'
  AND id NOT IN (SELECT tenant_id FROM sessions)
  AND id NOT IN (SELECT tenant_id FROM statements);

-- 3. Retired plans nobody ever used (no subscription, checkout, invitation or provider plan).
DELETE FROM plans
WHERE status = 'retired'
  AND id NOT IN (SELECT plan_id FROM subscriptions)
  AND id NOT IN (SELECT plan_id FROM checkouts)
  AND id NOT IN (SELECT plan_id FROM invitations WHERE plan_id IS NOT NULL)
  AND id NOT IN (SELECT plan_id FROM payment_plans);
