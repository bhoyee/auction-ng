-- Staff and roles part 1 (owner decision 2026-12-11): every function an admin
-- has can be given to any role. Admin-only checks that named a role become
-- permissions, and an admin may now give "Manage staff and roles" and
-- "Delete for good" to another role (the API lets only admins do so).

ALTER TABLE staff_roles DROP CONSTRAINT staff_role_root_permissions;
ALTER TABLE staff_roles DROP CONSTRAINT staff_role_permissions;
ALTER TABLE staff_roles ADD CONSTRAINT staff_role_permissions CHECK(permissions <@ ARRAY['dashboard.view','inventory.read','inventory.write','auctions.manage','pickup.manage','buyers.read','buyers.manage','support.manage','finance.read','refunds.manage','withdrawals.manage','wallet.manage','fees.manage','bids.cancel','audit.read','records.archive','staff.manage','records.purge','setup.manage','setup.read','bids.read','storage.manage','storage.adjust','lots.relist','lots.delete','batches.read','batches.receive','batches.manage','batches.costs','suppliers.read','suppliers.bank','lots.cost','invoices.read','invoices.manage','refunds.request','company.manage','risk.read','risk.manage','buyers.contact','buyers.export','buyers.email','buyers.email_group','buyers.email_approve','email.templates','expenses.read','expenses.record','expenses.approve','expenses.budget','reconciliation.manage','wallets.read','wallets.freeze','support.lead','reports.view','reports.manage','lots.control','auctions.control_all','buyers.names','reconciliation.correct','risk.rules','ledger.check']::text[] AND revision>0);

-- The admin role holds everything.
UPDATE staff_roles
  SET permissions = ARRAY(SELECT DISTINCT unnest(permissions || ARRAY['lots.control','auctions.control_all','buyers.names','reconciliation.correct','risk.rules','ledger.check']::text[]))
  WHERE built_in AND key = 'admin';

-- Keep what people could already do. Item control was for admins and
-- managers (every role but Support signs in as a manager) with
-- auctions.manage; full buyer names on items were for the same people.
UPDATE staff_roles
  SET permissions = array_append(permissions, 'lots.control'), revision = revision + 1
  WHERE key NOT IN ('admin', 'support') AND 'auctions.manage' = ANY (permissions)
  AND NOT ('lots.control' = ANY (permissions));
UPDATE staff_roles
  SET permissions = array_append(permissions, 'buyers.names'), revision = revision + 1
  WHERE key NOT IN ('admin', 'support') AND 'inventory.read' = ANY (permissions)
  AND NOT ('buyers.names' = ANY (permissions));
