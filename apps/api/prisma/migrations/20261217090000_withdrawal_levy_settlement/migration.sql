-- Failed transfers of ₦10,000 or more (owner rule, 2026-12-04). Paystack adds
-- a ₦50 stamp duty to these transfers and its transfer record doesn't say
-- whether that ₦50 comes back when a transfer fails. The buyer gets back what
-- Paystack returned straight away; the ₦50 waits (held in the wallet, or
-- still with the payout when a sent transfer was reversed) until finance
-- confirms what Paystack did with it. If it comes back, it goes to the buyer;
-- if Paystack kept it, the buyer bears it. GiddyDeal never pays it in advance.
ALTER TABLE withdrawals
  ADD COLUMN levy_status varchar(10),
  ADD COLUMN levy_hold_id uuid,
  ADD COLUMN levy_decided_by_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD COLUMN levy_decided_at timestamptz(3),
  ADD COLUMN levy_note_ciphertext bytea,
  ADD CONSTRAINT withdrawals_levy_status_check
    CHECK (levy_status IS NULL OR levy_status IN ('waiting', 'returned', 'kept')),
  -- Only a failed or reversed transfer that carried the stamp duty waits.
  ADD CONSTRAINT withdrawals_levy_needs_failure
    CHECK (levy_status IS NULL OR (levy_kobo > 0 AND status IN ('failed', 'reversed'))),
  -- Waiting has no decision; a decision has who, when and a note.
  ADD CONSTRAINT withdrawals_levy_decided
    CHECK (COALESCE(levy_status IN ('returned', 'kept'), false)
      = (levy_decided_by_id IS NOT NULL AND levy_decided_at IS NOT NULL AND levy_note_ciphertext IS NOT NULL)),
  ADD CONSTRAINT withdrawals_levy_not_own_decision
    CHECK (levy_decided_by_id IS NULL OR levy_decided_by_id <> user_id),
  ADD CONSTRAINT withdrawals_levy_hold_pair
    CHECK (levy_hold_id IS NULL OR levy_status IS NOT NULL),
  ADD CONSTRAINT withdrawals_levy_hold_fkey FOREIGN KEY (levy_hold_id, wallet_id)
    REFERENCES wallet_holds(id, wallet_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT withdrawals_levy_hold_key UNIQUE (levy_hold_id, wallet_id);
CREATE INDEX withdrawals_levy_waiting_idx ON withdrawals (levy_status, id) WHERE levy_status = 'waiting';
CREATE INDEX withdrawals_levy_decided_by_idx ON withdrawals (levy_decided_by_id);

-- The ₦50 settles once: nothing → waiting → returned or kept, never back.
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
 IF NOT (CASE
   WHEN OLD.levy_status IS NULL THEN NEW.levy_status IS NULL OR NEW.levy_status = 'waiting'
   WHEN OLD.levy_status = 'waiting' THEN NEW.levy_status IN ('waiting', 'returned', 'kept')
   ELSE NEW.levy_status = OLD.levy_status END)
 THEN RAISE EXCEPTION 'Invalid stamp duty transition'; END IF;
 IF (OLD.hold_id IS NOT NULL AND NEW.hold_id IS DISTINCT FROM OLD.hold_id)
 OR (OLD.payout_id IS NOT NULL AND NEW.payout_id IS DISTINCT FROM OLD.payout_id)
 OR (OLD.confirmed_at IS NOT NULL AND (NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at OR NEW.review_required IS DISTINCT FROM OLD.review_required))
 OR (OLD.attempted_at IS NOT NULL AND NEW.attempted_at IS DISTINCT FROM OLD.attempted_at)
 OR NEW.number IS DISTINCT FROM OLD.number
 OR NEW.retry_of_id IS DISTINCT FROM OLD.retry_of_id
 OR (OLD.confirmed_at IS NOT NULL AND NEW.review_reasons IS DISTINCT FROM OLD.review_reasons)
 OR (OLD.decided_by_id IS NOT NULL
     AND OLD.status NOT IN ('review', 'id_requested')
     AND (NEW.decided_by_id, NEW.decided_at, NEW.decision_note_ciphertext)
       IS DISTINCT FROM (OLD.decided_by_id, OLD.decided_at, OLD.decision_note_ciphertext))
 OR (OLD.levy_hold_id IS NOT NULL AND NEW.levy_hold_id IS DISTINCT FROM OLD.levy_hold_id)
 OR (OLD.levy_status IS NOT NULL AND OLD.levy_hold_id IS NULL AND NEW.levy_hold_id IS NOT NULL)
 OR (OLD.levy_decided_by_id IS NOT NULL
     AND (NEW.levy_decided_by_id, NEW.levy_decided_at, NEW.levy_note_ciphertext)
       IS DISTINCT FROM (OLD.levy_decided_by_id, OLD.levy_decided_at, OLD.levy_note_ciphertext))
 THEN RAISE EXCEPTION 'Withdrawal settlement binding is immutable'; END IF;
 RETURN NEW;
END; $$;
