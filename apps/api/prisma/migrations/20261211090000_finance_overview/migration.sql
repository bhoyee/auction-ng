-- Finance overview (2026-12-03, Finance part 3): monthly read models for the
-- P&L, revenue chart and wallet flows. Replaceable projections refreshed by
-- the analytics job; pages never read the ledger directly.

-- The item part of a staff refund, so refunds can be shown without VAT.
ALTER TABLE staff_refunds ADD COLUMN hammer_kobo bigint;
-- Bounded by the refund only: the rounded split of a later partial refund
-- can put the item part one kobo past amount minus fees.
ALTER TABLE staff_refunds ADD CONSTRAINT staff_refund_hammer
  CHECK (hammer_kobo IS NULL OR (hammer_kobo >= 0 AND hammer_kobo <= amount_kobo));
-- Known exactly when an invoice has a single refund; older mixed cases stay
-- unknown and the report falls back to amount minus fees.
ALTER TABLE staff_refunds DISABLE TRIGGER staff_refunds_immutable;
UPDATE staff_refunds r SET hammer_kobo = x.hammer
FROM (
  SELECT r2.id, (SELECT COALESCE(sum(l.refunded_hammer_kobo), 0) FROM invoice_lines l WHERE l.invoice_id = r2.invoice_id) AS hammer
  FROM staff_refunds r2
  WHERE (SELECT count(*) FROM staff_refunds r3 WHERE r3.invoice_id = r2.invoice_id) = 1
) x
WHERE x.id = r.id AND x.hammer <= r.amount_kobo;
ALTER TABLE staff_refunds ENABLE TRIGGER staff_refunds_immutable;

-- One row per Lagos month. A sale belongs to the month its auction closed (or
-- its fixed-price invoice was made), as in metrics_daily; refunds, wallet
-- movements and bid-cancellation charges to the month they happened. Stock
-- cost leaves out items whose price was refunded in full: they came back.
CREATE MATERIALIZED VIEW finance_monthly AS
WITH sales AS (
  SELECT date_trunc('month', COALESCE(s.end_at, i.created_at) AT TIME ZONE 'Africa/Lagos')::date AS month,
    i.id AS invoice_id, (p.id IS NOT NULL) AS fixed_price,
    i.hammer_total_kobo AS hammer, i.premium_kobo AS premium, i.lot_fee_kobo AS lot_fee
  FROM invoices i
  LEFT JOIN lot_settlements s ON s.invoice_id = i.id
  LEFT JOIN purchases p ON p.invoice_id = i.id
  WHERE i.status IN ('paid','refunded')
),
events AS (
  SELECT month,
    sum(hammer) FILTER (WHERE NOT fixed_price)::bigint AS auction_hammer,
    sum(hammer) FILTER (WHERE fixed_price)::bigint AS fixed_price_sales,
    sum(premium)::bigint AS premium, sum(lot_fee)::bigint AS lot_fees,
    0::bigint AS storage_fees, 0::bigint AS fee_refunds, 0::bigint AS item_refunds,
    0::bigint AS stock_cost, 0::bigint AS lots_sold, 0::bigint AS lots_without_cost,
    0::bigint AS topups, 0::bigint AS paid_items, 0::bigint AS withdrawn, 0::bigint AS wallet_refunds,
    0::bigint AS cancellation_fees
  FROM sales GROUP BY month
  UNION ALL
  SELECT sa.month, 0, 0, 0, 0, 0, 0, 0,
    COALESCE(sum(c.unit_cost_kobo), 0)::bigint, count(*)::bigint,
    count(*) FILTER (WHERE c.lot_id IS NULL)::bigint, 0, 0, 0, 0, 0
  FROM sales sa JOIN invoice_lines il ON il.invoice_id = sa.invoice_id
  LEFT JOIN lot_costs c ON c.lot_id = il.lot_id
  WHERE il.hammer_kobo = 0 OR il.refunded_hammer_kobo < il.hammer_kobo
  GROUP BY sa.month
  UNION ALL
  SELECT date_trunc('month', settled_at AT TIME ZONE 'Africa/Lagos')::date,
    0, 0, 0, 0, sum(storage_kobo)::bigint, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
  FROM pickup_storage_payments WHERE status = 'paid' AND settled_at IS NOT NULL GROUP BY 1
  UNION ALL
  SELECT date_trunc('month', created_at AT TIME ZONE 'Africa/Lagos')::date,
    0, 0, 0, 0, 0, sum(fee_kobo)::bigint,
    sum(COALESCE(hammer_kobo, amount_kobo - fee_kobo))::bigint, 0, 0, 0, 0, 0, 0, 0, 0
  FROM staff_refunds GROUP BY 1
  UNION ALL
  SELECT date_trunc('month', t.created_at AT TIME ZONE 'Africa/Lagos')::date,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    COALESCE(sum(t.amount_kobo) FILTER (WHERE t.type = 'topup'), 0)::bigint,
    COALESCE(sum(t.amount_kobo) FILTER (WHERE t.type = 'debit'), 0)::bigint,
    (COALESCE(sum(t.amount_kobo) FILTER (WHERE t.type = 'payout'), 0)
      - COALESCE(sum(t.amount_kobo) FILTER (WHERE t.type = 'refund' AND src.type = 'payout'), 0))::bigint,
    COALESCE(sum(t.amount_kobo) FILTER (WHERE t.type = 'refund' AND src.type = 'debit'), 0)::bigint, 0
  FROM ledger_transactions t
  LEFT JOIN ledger_transactions src ON src.id = t.source_transaction_id
  WHERE t.wallet_id IS NOT NULL AND t.amount_kobo IS NOT NULL
    AND t.type IN ('topup','debit','payout','refund')
  GROUP BY 1
  UNION ALL
  -- Staff-approved bid cancellations: the charge is taken when approved.
  SELECT date_trunc('month', created_at AT TIME ZONE 'Africa/Lagos')::date,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, sum(fee_kobo)::bigint
  FROM bid_cancellation_approvals
  WHERE status IN ('committed','completed') AND fee_kobo > 0 GROUP BY 1
)
SELECT month,
  COALESCE(sum(auction_hammer), 0)::bigint AS auction_hammer,
  COALESCE(sum(fixed_price_sales), 0)::bigint AS fixed_price_sales,
  sum(premium)::bigint AS premium, sum(lot_fees)::bigint AS lot_fees,
  sum(storage_fees)::bigint AS storage_fees, sum(fee_refunds)::bigint AS fee_refunds,
  sum(item_refunds)::bigint AS item_refunds, sum(stock_cost)::bigint AS stock_cost,
  sum(lots_sold)::bigint AS lots_sold, sum(lots_without_cost)::bigint AS lots_without_cost,
  sum(topups)::bigint AS topups, sum(paid_items)::bigint AS paid_items,
  sum(withdrawn)::bigint AS withdrawn, sum(wallet_refunds)::bigint AS wallet_refunds,
  sum(cancellation_fees)::bigint AS cancellation_fees
FROM events GROUP BY month;
CREATE UNIQUE INDEX finance_monthly_month_idx ON finance_monthly(month);

-- Customer money held right now: a liability, not revenue.
CREATE MATERIALIZED VIEW finance_wallet_float AS
SELECT 1::smallint AS id,
  COALESCE(sum(CASE WHEN a.kind = 'available' THEN CASE WHEN e.side = 'credit' THEN e.amount_kobo ELSE -e.amount_kobo END END), 0)::bigint AS available,
  COALESCE(sum(CASE WHEN a.kind = 'held' THEN CASE WHEN e.side = 'credit' THEN e.amount_kobo ELSE -e.amount_kobo END END), 0)::bigint AS held
FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id
WHERE a.wallet_id IS NOT NULL;
CREATE UNIQUE INDEX finance_wallet_float_id_idx ON finance_wallet_float(id);
