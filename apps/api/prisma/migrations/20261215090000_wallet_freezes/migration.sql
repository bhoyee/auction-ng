-- Finance › Wallets and ledger, part 2: freeze a buyer's wallet.
--
-- While a freeze is active the ledger service refuses new holds (bids,
-- pre-bids, withdrawal requests) and wallet debits other than storage, under
-- the same wallet row lock every ledger write takes. Money coming in, outbid
-- releases, settling holds that already exist and recording transfers that
-- already left the bank still post. One active freeze per wallet; rows are
-- kept as history (unfreezing fills the unfrozen_* columns once).

CREATE TABLE wallet_freezes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_id uuid NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  reason text NOT NULL,
  frozen_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  frozen_at timestamptz(3) NOT NULL DEFAULT now(),
  freeze_key varchar(160) NOT NULL,
  unfrozen_by uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  unfrozen_at timestamptz(3),
  unfreeze_reason text,
  unfreeze_key varchar(160),
  CONSTRAINT wallet_freezes_freeze_key_key UNIQUE (freeze_key),
  CONSTRAINT wallet_freezes_unfreeze_key_key UNIQUE (unfreeze_key),
  CONSTRAINT wallet_freezes_reason_check CHECK (char_length(reason) BETWEEN 10 AND 500),
  CONSTRAINT wallet_freezes_unfreeze_check CHECK (
    (unfrozen_at IS NULL AND unfrozen_by IS NULL AND unfreeze_reason IS NULL AND unfreeze_key IS NULL)
    OR (unfrozen_at IS NOT NULL AND unfrozen_by IS NOT NULL AND unfreeze_key IS NOT NULL
        AND char_length(unfreeze_reason) BETWEEN 10 AND 500 AND unfrozen_at >= frozen_at))
);
CREATE UNIQUE INDEX wallet_freezes_active_key ON wallet_freezes (wallet_id)
  WHERE unfrozen_at IS NULL;
CREATE INDEX wallet_freezes_wallet_idx ON wallet_freezes (wallet_id, frozen_at DESC);

-- A freeze is history: it can be closed once, never edited or deleted.
CREATE FUNCTION wallet_freezes_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'wallet freezes are kept as history';
  END IF;
  IF OLD.unfrozen_at IS NOT NULL
     OR NEW.id <> OLD.id OR NEW.wallet_id <> OLD.wallet_id OR NEW.reason <> OLD.reason
     OR NEW.frozen_by <> OLD.frozen_by OR NEW.frozen_at <> OLD.frozen_at
     OR NEW.freeze_key <> OLD.freeze_key THEN
    RAISE EXCEPTION 'a wallet freeze can only be closed once';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER wallet_freezes_guard BEFORE UPDATE OR DELETE ON wallet_freezes
  FOR EACH ROW EXECUTE FUNCTION wallet_freezes_guard();

-- Freeze and unfreeze buyer wallets: admins and finance by default; an admin
-- can give it to others.
ALTER TABLE staff_roles DROP CONSTRAINT staff_role_permissions;
ALTER TABLE staff_roles ADD CONSTRAINT staff_role_permissions CHECK(permissions <@ ARRAY['dashboard.view','inventory.read','inventory.write','auctions.manage','pickup.manage','buyers.read','buyers.manage','support.manage','finance.read','refunds.manage','withdrawals.manage','wallet.manage','fees.manage','bids.cancel','audit.read','records.archive','staff.manage','records.purge','setup.manage','setup.read','bids.read','storage.manage','storage.adjust','lots.relist','lots.delete','batches.read','batches.receive','batches.manage','batches.costs','suppliers.read','suppliers.bank','lots.cost','invoices.read','invoices.manage','refunds.request','company.manage','risk.read','risk.manage','buyers.contact','buyers.export','buyers.email','buyers.email_group','buyers.email_approve','email.templates','expenses.read','expenses.record','expenses.approve','expenses.budget','reconciliation.manage','wallets.read','wallets.freeze']::text[] AND revision>0);
UPDATE staff_roles SET permissions = array_append(permissions, 'wallets.freeze')
  WHERE built_in AND key IN ('admin', 'finance')
  AND NOT ('wallets.freeze' = ANY (permissions));

-- Freezing stops a queued withdrawal that was never sent (attempted_at unset
-- before and after) and returns its money: queued may now also go straight
-- to rejected, the same unsent condition that already allows queued to
-- review. Everything else is unchanged from 20261130090000_fraud_risk.
CREATE OR REPLACE FUNCTION guard_withdrawal_state() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT (CASE OLD.status
 WHEN 'draft' THEN NEW.status IN ('draft','review','queued','cancelled')
 WHEN 'review' THEN NEW.status IN ('review','queued','rejected','cancelled')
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
 THEN RAISE EXCEPTION 'Withdrawal settlement binding is immutable'; END IF;
 RETURN NEW;
END; $$;
