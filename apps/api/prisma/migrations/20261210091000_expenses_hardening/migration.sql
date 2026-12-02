-- Expenses hardening (2026-12-02, review of Finance part 2): the database,
-- not only the API, keeps approval and history honest.

-- Only an expense that needed approval can wait for one, so nothing moves
-- from pending to recorded without a decider.
ALTER TABLE expenses ADD CONSTRAINT expenses_pending_needs_approval
  CHECK (status <> 'pending' OR needed_approval);

-- A new expense starts undecided: recorded straight away, or waiting.
CREATE FUNCTION protect_expense_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status NOT IN ('recorded', 'pending')
    OR NEW.decided_by_id IS NOT NULL OR NEW.voided_by_id IS NOT NULL
    OR (NEW.status = 'recorded' AND NEW.needed_approval)
  THEN RAISE EXCEPTION 'a new expense starts undecided'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER expenses_protect_insert BEFORE INSERT ON expenses
  FOR EACH ROW EXECUTE FUNCTION protect_expense_insert();

-- Receipts are evidence: never swapped or removed.
CREATE FUNCTION protect_expense_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'expense receipts are immutable';
END $$;
CREATE TRIGGER expense_receipts_protect BEFORE UPDATE OR DELETE ON expense_receipts
  FOR EACH ROW EXECUTE FUNCTION protect_expense_receipt();

-- TRUNCATE skips row triggers, so refuse it outright.
CREATE FUNCTION refuse_expense_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'expense history is immutable';
END $$;
CREATE TRIGGER expenses_no_truncate BEFORE TRUNCATE ON expenses
  FOR EACH STATEMENT EXECUTE FUNCTION refuse_expense_truncate();
CREATE TRIGGER expense_receipts_no_truncate BEFORE TRUNCATE ON expense_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION refuse_expense_truncate();
