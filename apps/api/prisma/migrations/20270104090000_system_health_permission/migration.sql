-- Engineering › System health (2026-12-14): a new permission, system.view,
-- for the read-only System health page. Admins hold it; an admin may give it
-- to any role.

ALTER TABLE staff_roles DROP CONSTRAINT staff_role_permissions;
ALTER TABLE staff_roles ADD CONSTRAINT staff_role_permissions CHECK(permissions <@ ARRAY['dashboard.view','inventory.read','inventory.write','auctions.manage','pickup.manage','buyers.read','buyers.manage','support.manage','finance.read','refunds.manage','withdrawals.manage','wallet.manage','fees.manage','bids.cancel','audit.read','records.archive','staff.manage','records.purge','setup.manage','setup.read','bids.read','storage.manage','storage.adjust','lots.relist','lots.delete','batches.read','batches.receive','batches.manage','batches.costs','suppliers.read','suppliers.bank','lots.cost','invoices.read','invoices.manage','refunds.request','company.manage','risk.read','risk.manage','buyers.contact','buyers.export','buyers.email','buyers.email_group','buyers.email_approve','email.templates','expenses.read','expenses.record','expenses.approve','expenses.budget','reconciliation.manage','wallets.read','wallets.freeze','support.lead','reports.view','reports.manage','lots.control','auctions.control_all','buyers.names','reconciliation.correct','risk.rules','ledger.check','system.view']::text[] AND revision>0);

UPDATE staff_roles
  SET permissions = array_append(permissions, 'system.view'), revision = revision + 1
  WHERE built_in AND key = 'admin' AND NOT ('system.view' = ANY (permissions));
