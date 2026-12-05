-- One correction per Paystack payment (review of the reconciliation redesign,
-- 2026-12-05). A payment started before midnight and confirmed after it is
-- matched on both days, so it can have an exception on each; the correction
-- is unique per payment reference, not per exception, so it moves money once.
ALTER TABLE ledger_corrections ADD COLUMN reference varchar(160);
ALTER TABLE ledger_corrections DISABLE TRIGGER ledger_corrections_immutable;
UPDATE ledger_corrections c SET reference = e.reference
  FROM reconciliation_exceptions e WHERE e.id = c.exception_id;
ALTER TABLE ledger_corrections ENABLE TRIGGER ledger_corrections_immutable;
ALTER TABLE ledger_corrections ALTER COLUMN reference SET NOT NULL;
ALTER TABLE ledger_corrections ADD CONSTRAINT ledger_corrections_reference_key UNIQUE (reference);
