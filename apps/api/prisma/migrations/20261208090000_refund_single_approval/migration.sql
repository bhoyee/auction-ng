-- Refunds need one approval (owner, 2026-12-02): anyone with refunds.manage
-- (admins have it and can give it to others), never the person who asked.
-- Replaces the manager-then-admin rule of 2026-11-26. History stays
-- unchangeable; earlier decisions keep their recorded first approval.

ALTER TABLE refund_requests DROP CONSTRAINT refund_requests_both_approved;

-- The person who asked can't approve their own refund. NOT VALID: earlier
-- decisions (made under the two-person rule) are left as they were.
ALTER TABLE refund_requests ADD CONSTRAINT refund_requests_not_own CHECK (
  status <> 'approved' OR decided_by_id IS NULL OR decided_by_id <> requested_by_id) NOT VALID;

CREATE OR REPLACE FUNCTION protect_refund_request() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status <> 'requested'
    OR (NEW.id, NEW.invoice_id, NEW.requested_by_id, NEW.reason, NEW.amount_kobo, NEW.created_at)
      IS DISTINCT FROM (OLD.id, OLD.invoice_id, OLD.requested_by_id, OLD.reason, OLD.amount_kobo, OLD.created_at)
    OR (OLD.first_approved_by_id IS NOT NULL
      AND (NEW.first_approved_by_id, NEW.first_approved_at) IS DISTINCT FROM (OLD.first_approved_by_id, OLD.first_approved_at))
  THEN RAISE EXCEPTION 'refund request history is immutable'; END IF;
  RETURN NEW;
END $$;
