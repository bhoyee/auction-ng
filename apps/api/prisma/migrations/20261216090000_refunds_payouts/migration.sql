-- Finance › Refunds and payouts (owner mockups admin-refunds.png and
-- admin-payout.png, 2026-12-04). One queue for refund requests and buyer
-- withdrawals. Refund rules are unchanged (one approval by someone with
-- refunds.manage, never the requester). New: a withdrawal above an
-- admin-set amount (default ₦50,000) always waits for one finance approval,
-- after the existing checks.

-- Short references staff can read out and link to: REF-0001, PAY-0001.
CREATE SEQUENCE refund_request_number_seq;
CREATE SEQUENCE withdrawal_number_seq;
ALTER TABLE refund_requests ADD COLUMN number bigint;
ALTER TABLE withdrawals ADD COLUMN number bigint;
-- Number existing rows in the order they were made. The history guards would
-- refuse these updates; nothing else changes.
ALTER TABLE refund_requests DISABLE TRIGGER USER;
UPDATE refund_requests r SET number = n.rn
  FROM (SELECT id, row_number() OVER (ORDER BY created_at, id) AS rn FROM refund_requests) n
 WHERE n.id = r.id;
ALTER TABLE refund_requests ENABLE TRIGGER USER;
ALTER TABLE withdrawals DISABLE TRIGGER USER;
UPDATE withdrawals w SET number = n.rn
  FROM (SELECT id, row_number() OVER (ORDER BY created_at, id) AS rn FROM withdrawals) n
 WHERE n.id = w.id;
ALTER TABLE withdrawals ENABLE TRIGGER USER;
SELECT setval('refund_request_number_seq', COALESCE((SELECT max(number) FROM refund_requests), 0) + 1, false);
SELECT setval('withdrawal_number_seq', COALESCE((SELECT max(number) FROM withdrawals), 0) + 1, false);
ALTER TABLE refund_requests
  ALTER COLUMN number SET DEFAULT nextval('refund_request_number_seq'),
  ALTER COLUMN number SET NOT NULL,
  ADD CONSTRAINT refund_requests_number_key UNIQUE (number);
ALTER TABLE withdrawals
  ALTER COLUMN number SET DEFAULT nextval('withdrawal_number_seq'),
  ALTER COLUMN number SET NOT NULL,
  ADD CONSTRAINT withdrawals_number_key UNIQUE (number);
ALTER SEQUENCE refund_request_number_seq OWNED BY refund_requests.number;
ALTER SEQUENCE withdrawal_number_seq OWNED BY withdrawals.number;

-- Refunds: finance can send a request back to the person who asked, with a
-- note (kept in decision_ciphertext). It is then closed; the requester
-- edits and resubmits it as a new request linked to the old one, so history
-- is never rewritten. A request may point at the support ticket behind it.
ALTER TABLE refund_requests DROP CONSTRAINT refund_requests_status_check;
ALTER TABLE refund_requests ADD CONSTRAINT refund_requests_status_check
  CHECK (status IN ('requested', 'approved', 'rejected', 'sent_back'));
ALTER TABLE refund_requests
  ADD COLUMN ticket_id uuid REFERENCES support_conversations(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD COLUMN resubmits_id uuid REFERENCES refund_requests(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT refund_requests_resubmits_key UNIQUE (resubmits_id);
CREATE INDEX refund_requests_ticket_idx ON refund_requests (ticket_id);
CREATE INDEX refund_requests_queue_recent_idx ON refund_requests (created_at DESC, id DESC);

CREATE OR REPLACE FUNCTION protect_refund_request() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status <> 'requested'
    OR (NEW.id, NEW.invoice_id, NEW.requested_by_id, NEW.reason, NEW.amount_kobo, NEW.created_at,
        NEW.number, NEW.ticket_id, NEW.resubmits_id)
      IS DISTINCT FROM (OLD.id, OLD.invoice_id, OLD.requested_by_id, OLD.reason, OLD.amount_kobo, OLD.created_at,
        OLD.number, OLD.ticket_id, OLD.resubmits_id)
    OR (OLD.first_approved_by_id IS NOT NULL
      AND (NEW.first_approved_by_id, NEW.first_approved_at) IS DISTINCT FROM (OLD.first_approved_by_id, OLD.first_approved_at))
  THEN RAISE EXCEPTION 'refund request history is immutable'; END IF;
  RETURN NEW;
END $$;

-- Withdrawals: why a person must look (fixed at confirmation), who decided
-- and their note, asking the buyer for ID, Paystack's failure reason, and a
-- finance retry of a failed transfer (a new reservation and transfer, at most
-- one per failed withdrawal, so a retry can never be sent twice).
ALTER TABLE withdrawals
  ADD COLUMN review_reasons text[] NOT NULL DEFAULT '{}',
  ADD COLUMN decided_by_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD COLUMN decided_at timestamptz(3),
  ADD COLUMN decision_note_ciphertext bytea,
  ADD COLUMN id_requested_at timestamptz(3),
  ADD COLUMN id_requested_by_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD COLUMN failure_reason varchar(200),
  ADD COLUMN retry_of_id uuid REFERENCES withdrawals(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT withdrawals_retry_of_key UNIQUE (retry_of_id),
  ADD CONSTRAINT withdrawals_review_reasons_check CHECK (review_reasons <@ ARRAY[
    'over_limit', 'unspent_topup', 'account_held', 'bank_funds', 'risk_check']::text[]),
  ADD CONSTRAINT withdrawals_not_own_decision CHECK (decided_by_id IS NULL OR decided_by_id <> user_id);
CREATE INDEX withdrawals_decided_by_idx ON withdrawals (decided_by_id);
CREATE INDEX withdrawals_id_requested_by_idx ON withdrawals (id_requested_by_id);
CREATE INDEX withdrawals_queue_idx ON withdrawals (status, confirmed_at, id) WHERE confirmed_at IS NOT NULL;

ALTER TABLE withdrawals DROP CONSTRAINT withdrawals_status_check;
ALTER TABLE withdrawals ADD CONSTRAINT withdrawals_status_check CHECK(status IN (
  'draft', 'review', 'id_requested', 'queued', 'processing', 'pending', 'success',
  'failed', 'reversed', 'rejected', 'cancelled'));
ALTER TABLE withdrawals DROP CONSTRAINT withdrawals_processing_issue_check;
ALTER TABLE withdrawals ADD CONSTRAINT withdrawals_processing_issue_check
  CHECK (processing_issue IS NULL OR processing_issue IN ('provider_account', 'low_balance'));

-- Asked for ID is a pause inside review: the money stays held until finance
-- approves, rejects, or the buyer cancels. The other transitions are as before.
CREATE OR REPLACE FUNCTION guard_withdrawal_state() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT (CASE OLD.status
 WHEN 'draft' THEN NEW.status IN ('draft','review','queued','cancelled')
 WHEN 'review' THEN NEW.status IN ('review','id_requested','queued','rejected','cancelled')
 WHEN 'id_requested' THEN NEW.status IN ('id_requested','queued','rejected','cancelled')
 WHEN 'queued' THEN NEW.status IN ('queued','processing')
   OR (NEW.status IN ('review','rejected') AND OLD.attempted_at IS NULL AND NEW.attempted_at IS NULL)
 WHEN 'processing' THEN NEW.status IN ('processing','pending','success','failed','reversed')
 WHEN 'pending' THEN NEW.status IN ('pending','success','failed','reversed')
 WHEN 'success' THEN NEW.status IN ('success','reversed')
 ELSE NEW.status=OLD.status END) THEN RAISE EXCEPTION 'Invalid withdrawal transition'; END IF;
 IF (OLD.hold_id IS NOT NULL AND NEW.hold_id IS DISTINCT FROM OLD.hold_id)
 OR (OLD.payout_id IS NOT NULL AND NEW.payout_id IS DISTINCT FROM OLD.payout_id)
 OR (OLD.confirmed_at IS NOT NULL AND (NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at OR NEW.review_required IS DISTINCT FROM OLD.review_required))
 OR (OLD.attempted_at IS NOT NULL AND NEW.attempted_at IS DISTINCT FROM OLD.attempted_at)
 OR NEW.number IS DISTINCT FROM OLD.number
 OR NEW.retry_of_id IS DISTINCT FROM OLD.retry_of_id
 OR (OLD.confirmed_at IS NOT NULL AND NEW.review_reasons IS DISTINCT FROM OLD.review_reasons)
 OR (OLD.decided_by_id IS NOT NULL AND (NEW.decided_by_id, NEW.decided_at, NEW.decision_note_ciphertext)
     IS DISTINCT FROM (OLD.decided_by_id, OLD.decided_at, OLD.decision_note_ciphertext))
 THEN RAISE EXCEPTION 'Withdrawal settlement binding is immutable'; END IF;
 RETURN NEW;
END; $$;

-- The approval amount, set by admins (wallet.manage) in Fees and rules.
-- Kept apart from wallet_controls, whose shape installed apps read strictly.
CREATE TABLE payout_rules (
  id smallint PRIMARY KEY CHECK (id = 1),
  approval_above_kobo bigint NOT NULL CHECK (approval_above_kobo BETWEEN 0 AND 9007199254740991),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
INSERT INTO payout_rules (id, approval_above_kobo) VALUES (1, 5000000);
CREATE INDEX payout_rules_updated_by_idx ON payout_rules (updated_by_id);

-- Staff bell: a refund waiting, a failed transfer, our Paystack balance too
-- low for approved payouts.
ALTER TABLE staff_activity_events DROP CONSTRAINT staff_activity_events_kind_check;
ALTER TABLE staff_activity_events ADD CONSTRAINT staff_activity_events_kind_check
  CHECK (kind IN ('withdrawal.review', 'bid-cancellation.review', 'support.open',
    'support.reply', 'sale.completed', 'workspace.changed',
    'bidding.paused', 'bidding.resumed', 'risk.flag', 'email-group.review',
    'system.disk', 'expense.review', 'reconciliation.exceptions',
    'ledger.integrity', 'refund.review', 'withdrawal.failed',
    'payouts.low_balance'));
