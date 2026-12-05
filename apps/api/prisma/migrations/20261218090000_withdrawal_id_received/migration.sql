-- Ask for ID, then "Mark ID received" (owner, 2026-12-05). The buyer replies
-- to our email with their ID; finance records that it arrived so the queue
-- shows "ID received: ready to review" instead of "waiting for the buyer",
-- and the buyer's banner goes away. Recorded once, never by the buyer.
ALTER TABLE withdrawals
  ADD COLUMN id_received_at timestamptz(3),
  ADD COLUMN id_received_by_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT withdrawals_id_received_pair
    CHECK ((id_received_at IS NULL) = (id_received_by_id IS NULL)),
  ADD CONSTRAINT withdrawals_id_received_needs_request
    CHECK (id_received_at IS NULL OR id_requested_at IS NOT NULL),
  ADD CONSTRAINT withdrawals_id_received_not_own
    CHECK (id_received_by_id IS NULL OR id_received_by_id <> user_id);
CREATE INDEX withdrawals_id_received_by_idx ON withdrawals (id_received_by_id);

-- Once recorded, who and when never change.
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
 OR (OLD.id_received_by_id IS NOT NULL
     AND (NEW.id_received_by_id, NEW.id_received_at)
       IS DISTINCT FROM (OLD.id_received_by_id, OLD.id_received_at))
 THEN RAISE EXCEPTION 'Withdrawal settlement binding is immutable'; END IF;
 RETURN NEW;
END; $$;
