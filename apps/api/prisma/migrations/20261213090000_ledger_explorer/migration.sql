-- Ledger explorer (Finance part 4b, 2026-12-03): filtering by type, newest
-- first, without scanning the whole ledger.
CREATE INDEX IF NOT EXISTS ledger_transactions_operation_idx
  ON ledger_transactions (operation, created_at, id);
