-- Insights › Reports part 1 (2026-12-10). Read-only projections; nothing
-- here changes bids, wallets, invoices or the ledger.

-- reports.view opens Sales, Auctions, Inventory, Buyers and Operations;
-- reports.manage makes schedules and custom exports (admins by default).
ALTER TABLE staff_roles DROP CONSTRAINT staff_role_permissions;
ALTER TABLE staff_roles ADD CONSTRAINT staff_role_permissions CHECK(permissions <@ ARRAY['dashboard.view','inventory.read','inventory.write','auctions.manage','pickup.manage','buyers.read','buyers.manage','support.manage','finance.read','refunds.manage','withdrawals.manage','wallet.manage','fees.manage','bids.cancel','audit.read','records.archive','staff.manage','records.purge','setup.manage','setup.read','bids.read','storage.manage','storage.adjust','lots.relist','lots.delete','batches.read','batches.receive','batches.manage','batches.costs','suppliers.read','suppliers.bank','lots.cost','invoices.read','invoices.manage','refunds.request','company.manage','risk.read','risk.manage','buyers.contact','buyers.export','buyers.email','buyers.email_group','buyers.email_approve','email.templates','expenses.read','expenses.record','expenses.approve','expenses.budget','reconciliation.manage','wallets.read','wallets.freeze','support.lead','reports.view','reports.manage']::text[] AND revision>0);
UPDATE staff_roles SET permissions = array_append(permissions, 'reports.view')
  WHERE built_in AND key IN ('admin', 'manager', 'finance')
  AND NOT ('reports.view' = ANY (permissions));
UPDATE staff_roles SET permissions = array_append(permissions, 'reports.manage')
  WHERE built_in AND key = 'admin'
  AND NOT ('reports.manage' = ANY (permissions));

-- Sales and Auctions reports: lots that closed, per Lagos day, 3-hour block
-- of the closing time, category, location and planned run time. Built from
-- analytics_lot_facts, the same source as metrics_daily, and refreshed in the
-- same transaction, so report totals always equal the Overview's.
CREATE MATERIALIZED VIEW report_lots_daily AS
SELECT f.closed_day AS day,
  (extract(hour FROM f.closed_at AT TIME ZONE 'Africa/Lagos')::int / 3)::smallint AS block,
  f.category_id, f.location_id,
  COALESCE(round(l.original_run_time_ms / 3600000.0), 0)::smallint AS run_hours,
  count(*)::bigint AS closed,
  count(*) FILTER (WHERE f.won)::bigint AS sold,
  COALESCE(sum(f.hammer), 0)::bigint AS gmv,
  COALESCE(sum(f.retail) FILTER (WHERE f.won), 0)::bigint AS retail_sold,
  COALESCE(sum(f.accepted), 0)::bigint AS bids
FROM analytics_lot_facts f
JOIN lots l ON l.id = f.id
WHERE f.closed_day IS NOT NULL
GROUP BY 1, 2, 3, 4, 5;
CREATE UNIQUE INDEX report_lots_daily_key_idx
  ON report_lots_daily (day, block, category_id, location_id, run_hours);
CREATE INDEX report_lots_daily_category_idx ON report_lots_daily (category_id, day);
CREATE INDEX report_lots_daily_location_idx ON report_lots_daily (location_id, day);
