-- Finance › Reconciliation redesign (owner mockup admin-recon.png, 2026-12-05).
-- Run time, settlements (left out) and permissions stay as decided on
-- 2026-12-03. Adds: the raw Paystack records every check read, three more
-- kinds of problem, fixes that post through the ledger (corrections, with one
-- admin approval for now), refunds to the sender, payout status sync,
-- attachments on explanations, failed checks, and "adjusted later" notes on
-- closed days.

-- Days: failed checks, who reopened and why, and fixes made after closing.
ALTER TABLE reconciliation_days
  ADD COLUMN failed_at timestamptz(3),
  ADD COLUMN failures integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  ADD COLUMN reopened_by_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD COLUMN reopened_at timestamptz(3),
  ADD COLUMN reopen_reason varchar(500),
  ADD COLUMN adjusted_at timestamptz(3),
  ADD COLUMN adjusted_by_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD COLUMN adjusted_note varchar(300),
  ADD CONSTRAINT reconciliation_days_reopened CHECK (
    (reopened_at IS NULL) = (reopened_by_id IS NULL)
    AND (reopened_at IS NULL) = (reopen_reason IS NULL)),
  ADD CONSTRAINT reconciliation_days_adjusted CHECK (
    (adjusted_at IS NULL) = (adjusted_by_id IS NULL)
    AND (adjusted_at IS NULL) = (adjusted_note IS NULL)
    AND (adjusted_at IS NULL OR status = 'closed' OR reopened_at IS NOT NULL));
CREATE INDEX reconciliation_days_reopened_by_idx ON reconciliation_days (reopened_by_id);
CREATE INDEX reconciliation_days_adjusted_by_idx ON reconciliation_days (adjusted_by_id);

-- A closed day is still frozen, except for the note that a later fix was
-- posted for it (always posted on the day it was made, never on this one).
CREATE OR REPLACE FUNCTION reconciliation_closed_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'reconciliation_days' THEN
    IF OLD.status = 'closed' AND NEW.status = 'closed'
       AND (to_jsonb(NEW) - ARRAY['adjusted_at','adjusted_by_id','adjusted_note','updated_at'])
           IS DISTINCT FROM
           (to_jsonb(OLD) - ARRAY['adjusted_at','adjusted_by_id','adjusted_note','updated_at']) THEN
      RAISE EXCEPTION 'A closed reconciliation day cannot change.';
    END IF;
    RETURN NEW;
  END IF;
  -- Both days: a row may neither leave nor join a closed day.
  IF EXISTS (SELECT 1 FROM reconciliation_days d
              WHERE d.day IN (NEW.day, OLD.day) AND d.status = 'closed') THEN
    RAISE EXCEPTION 'A closed reconciliation day cannot change.';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;

-- Exceptions: more kinds and resolutions, and what each fix touched.
ALTER TABLE reconciliation_exceptions
  DROP CONSTRAINT reconciliation_exceptions_kind_check,
  ADD CONSTRAINT reconciliation_exceptions_kind_check CHECK (kind IN (
    'missing_ours', 'missing_paystack', 'amount', 'no_wallet', 'duplicate', 'payout', 'other')),
  DROP CONSTRAINT reconciliation_exceptions_status_check,
  ADD CONSTRAINT reconciliation_exceptions_status_check CHECK (status IN (
    'open', 'cleared', 'explained', 'credited', 'corrected', 'refunded', 'synced')),
  ADD COLUMN ledger_kobo bigint CHECK (ledger_kobo >= 0),
  ADD COLUMN paystack_fee_kobo bigint CHECK (paystack_fee_kobo >= 0),
  ADD COLUMN origin_day date,
  ADD COLUMN ledger_transaction_id uuid REFERENCES ledger_transactions(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD COLUMN support_conversation_id uuid REFERENCES support_conversations(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD COLUMN refund_id varchar(64),
  ADD COLUMN refund_status varchar(20) CHECK (refund_status IN (
    'requesting', 'pending', 'processing', 'needs_attention', 'processed', 'failed')),
  ADD COLUMN refund_requested_by_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD COLUMN refund_requested_at timestamptz(3),
  DROP CONSTRAINT reconciliation_exceptions_resolution,
  ADD CONSTRAINT reconciliation_exceptions_resolution CHECK (
    (status = 'open') = (resolved_at IS NULL)
    AND (status <> 'explained' OR (note IS NOT NULL AND resolved_by_id IS NOT NULL))
    AND (status <> 'credited' OR (resolved_by_id IS NOT NULL AND direction = 'in'))
    AND (status <> 'corrected' OR (resolved_by_id IS NOT NULL AND ledger_transaction_id IS NOT NULL AND direction = 'in'))
    AND (status <> 'refunded' OR (kind = 'no_wallet' AND refund_status = 'processed'))
    AND (status <> 'synced' OR (resolved_by_id IS NOT NULL AND direction = 'out'))),
  ADD CONSTRAINT reconciliation_exceptions_refund CHECK (
    (refund_status IS NULL) = (refund_requested_at IS NULL)
    AND (refund_requested_at IS NULL) = (refund_requested_by_id IS NULL)
    AND (refund_status IS NULL OR kind = 'no_wallet')
    AND (refund_id IS NULL OR refund_status IS NOT NULL));
CREATE INDEX reconciliation_exceptions_ledger_idx ON reconciliation_exceptions (ledger_transaction_id);
CREATE INDEX reconciliation_exceptions_conversation_idx ON reconciliation_exceptions (support_conversation_id);
CREATE INDEX reconciliation_exceptions_refund_by_idx ON reconciliation_exceptions (refund_requested_by_id);
CREATE INDEX reconciliation_exceptions_refund_idx ON reconciliation_exceptions (refund_status) WHERE refund_status IS NOT NULL;
CREATE INDEX reconciliation_exceptions_origin_idx ON reconciliation_exceptions (origin_day) WHERE origin_day IS NOT NULL;

-- What Paystack said, as each check read it: kept so a check can be repeated
-- and audited. Never edited; a changed record is a new row. The payload holds
-- names and accounts, so it is encrypted.
CREATE TABLE reconciliation_paystack_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  day date NOT NULL REFERENCES reconciliation_days(day) ON DELETE RESTRICT ON UPDATE RESTRICT,
  kind varchar(12) NOT NULL CHECK (kind IN ('transaction', 'transfer')),
  reference varchar(160) NOT NULL CHECK (btrim(reference) <> ''),
  found boolean NOT NULL,
  amount_kobo bigint CHECK (amount_kobo >= 0),
  fee_kobo bigint CHECK (fee_kobo >= 0),
  status varchar(40),
  payload_hash char(64) NOT NULL CHECK (payload_hash ~ '^[a-f0-9]{64}$'),
  payload_ciphertext bytea NOT NULL,
  fetched_at timestamptz(3) NOT NULL DEFAULT now(),
  CONSTRAINT reconciliation_paystack_items_found CHECK (found OR (amount_kobo IS NULL AND fee_kobo IS NULL AND status IS NULL)),
  UNIQUE (day, kind, reference, payload_hash)
);
CREATE INDEX reconciliation_paystack_items_reference_idx ON reconciliation_paystack_items (reference, fetched_at);
CREATE FUNCTION reject_reconciliation_item_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Paystack records read by reconciliation are never edited.';
END $$;
CREATE TRIGGER reconciliation_paystack_items_immutable BEFORE UPDATE OR DELETE ON reconciliation_paystack_items
  FOR EACH ROW EXECUTE FUNCTION reject_reconciliation_item_change();

-- Corrections to a buyer's wallet (owner, 2026-12-05): one admin approves and
-- posts in a single step for now. requested_by and approved_by are kept apart
-- so a second approver can be required later without changing this table.
-- One correction per exception; the ledger journal is posted once.
CREATE TABLE ledger_corrections (
  id uuid PRIMARY KEY,
  exception_id uuid UNIQUE REFERENCES reconciliation_exceptions(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  wallet_id uuid NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  amount_kobo bigint NOT NULL CHECK (amount_kobo <> 0 AND amount_kobo BETWEEN -9007199254740991 AND 9007199254740991),
  reason varchar(500) NOT NULL CHECK (length(btrim(reason)) >= 10),
  status varchar(10) NOT NULL DEFAULT 'posted' CHECK (status IN ('posted')),
  requested_by_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  approved_by_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ledger_transaction_id uuid NOT NULL UNIQUE REFERENCES ledger_transactions(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX ledger_corrections_wallet_idx ON ledger_corrections (wallet_id, created_at);
CREATE INDEX ledger_corrections_requested_by_idx ON ledger_corrections (requested_by_id);
CREATE INDEX ledger_corrections_approved_by_idx ON ledger_corrections (approved_by_id);
CREATE FUNCTION reject_ledger_correction_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Corrections are never edited; post another correction.';
END $$;
CREATE TRIGGER ledger_corrections_immutable BEFORE UPDATE OR DELETE ON ledger_corrections
  FOR EACH ROW EXECUTE FUNCTION reject_ledger_correction_change();

-- An optional file with an explanation (a photo or a PDF, encrypted).
CREATE TABLE reconciliation_attachments (
  exception_id uuid PRIMARY KEY REFERENCES reconciliation_exceptions(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  name varchar(160) NOT NULL CHECK (btrim(name) <> ''),
  content_type varchar(40) NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  bytes integer NOT NULL CHECK (bytes BETWEEN 1 AND 5242880),
  content_ciphertext bytea NOT NULL,
  created_by_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX reconciliation_attachments_created_by_idx ON reconciliation_attachments (created_by_id);
CREATE TRIGGER reconciliation_attachments_immutable BEFORE UPDATE OR DELETE ON reconciliation_attachments
  FOR EACH ROW EXECUTE FUNCTION reject_reconciliation_item_change();

-- Finance and admins hear when a day couldn't be checked after three tries,
-- and get a short summary every Monday.
ALTER TABLE staff_activity_events DROP CONSTRAINT staff_activity_events_kind_check;
ALTER TABLE staff_activity_events ADD CONSTRAINT staff_activity_events_kind_check
  CHECK (kind IN ('withdrawal.review', 'bid-cancellation.review', 'support.open',
    'support.reply', 'sale.completed', 'workspace.changed',
    'bidding.paused', 'bidding.resumed', 'risk.flag', 'email-group.review',
    'system.disk', 'expense.review', 'reconciliation.exceptions', 'ledger.integrity',
    'refund.review', 'withdrawal.failed', 'payouts.low_balance',
    'reconciliation.failed', 'reconciliation.weekly'));

-- Finance overview: a correction is not new money in or a purchase. A credit
-- correction adds to top-ups (money that did arrive), a debit correction takes
-- away from them (money that never arrived), and neither counts as paid items.
DROP MATERIALIZED VIEW finance_monthly;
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
    (COALESCE(sum(t.amount_kobo) FILTER (WHERE t.type = 'topup'), 0)
      - COALESCE(sum(t.amount_kobo) FILTER (WHERE t.type = 'debit' AND t.reference LIKE 'correction:%'), 0))::bigint,
    COALESCE(sum(t.amount_kobo) FILTER (WHERE t.type = 'debit' AND t.reference NOT LIKE 'correction:%'), 0)::bigint,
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
