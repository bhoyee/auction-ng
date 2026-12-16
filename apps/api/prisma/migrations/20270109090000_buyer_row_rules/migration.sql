-- Row rules (2026-12-16): while the API answers a buyer, it names that buyer
-- in auction_ng.buyer_id and only that buyer's rows exist for it. With nobody
-- named (staff, workers, webhooks, an older API) nothing changes. The owner's
-- login is never limited, so migrations, backups and reports are unaffected.
-- The (SELECT ...) form makes PostgreSQL read the setting once per query.

-- Payments go on while this runs. Take all five tables together or not at all,
-- giving up after half a second and trying again, so a long read never makes
-- buyers queue behind this change. Half a second is also sooner than PostgreSQL
-- looks for deadlocks, so this steps back rather than a buyer's withdrawal.
DO $$
BEGIN
  PERFORM set_config('lock_timeout', '500ms', true);
  FOR attempt IN 1..120 LOOP
    BEGIN
      LOCK TABLE withdrawals, wallets, withdrawal_banks, withdrawal_bank_changes,
        virtual_accounts IN ACCESS EXCLUSIVE MODE;
      RETURN;
    EXCEPTION WHEN lock_not_available THEN
      IF attempt = 120 THEN RAISE; END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;

ALTER TABLE wallets ENABLE ROW LEVEL SECURITY;
CREATE POLICY buyer_own_rows ON wallets USING (
  (SELECT nullif(current_setting('auction_ng.buyer_id', true), '')) IS NULL
  OR user_id = (SELECT nullif(current_setting('auction_ng.buyer_id', true), '')::uuid));

ALTER TABLE withdrawals ENABLE ROW LEVEL SECURITY;
CREATE POLICY buyer_own_rows ON withdrawals USING (
  (SELECT nullif(current_setting('auction_ng.buyer_id', true), '')) IS NULL
  OR user_id = (SELECT nullif(current_setting('auction_ng.buyer_id', true), '')::uuid));

ALTER TABLE withdrawal_banks ENABLE ROW LEVEL SECURITY;
CREATE POLICY buyer_own_rows ON withdrawal_banks USING (
  (SELECT nullif(current_setting('auction_ng.buyer_id', true), '')) IS NULL
  OR user_id = (SELECT nullif(current_setting('auction_ng.buyer_id', true), '')::uuid));

ALTER TABLE withdrawal_bank_changes ENABLE ROW LEVEL SECURITY;
CREATE POLICY buyer_own_rows ON withdrawal_bank_changes USING (
  (SELECT nullif(current_setting('auction_ng.buyer_id', true), '')) IS NULL
  OR user_id = (SELECT nullif(current_setting('auction_ng.buyer_id', true), '')::uuid));

ALTER TABLE virtual_accounts ENABLE ROW LEVEL SECURITY;
CREATE POLICY buyer_own_rows ON virtual_accounts USING (
  (SELECT nullif(current_setting('auction_ng.buyer_id', true), '')) IS NULL
  OR user_id = (SELECT nullif(current_setting('auction_ng.buyer_id', true), '')::uuid));
