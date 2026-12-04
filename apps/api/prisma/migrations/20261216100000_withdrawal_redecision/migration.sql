-- A withdrawal approved by finance can be held again before it is sent (a
-- risk flag, a staff hold or a suspension moves it from queued back to
-- review). Finance must then be able to decide it again, or its money stays
-- held. The decision fields may change only while it waits for review; the
-- buyer still can't decide their own (withdrawals_not_own_decision).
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
 OR (OLD.decided_by_id IS NOT NULL
     AND OLD.status NOT IN ('review', 'id_requested')
     AND (NEW.decided_by_id, NEW.decided_at, NEW.decision_note_ciphertext)
       IS DISTINCT FROM (OLD.decided_by_id, OLD.decided_at, OLD.decision_note_ciphertext))
 THEN RAISE EXCEPTION 'Withdrawal settlement binding is immutable'; END IF;
 RETURN NEW;
END; $$;
