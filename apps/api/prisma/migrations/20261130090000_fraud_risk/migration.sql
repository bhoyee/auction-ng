-- Fraud and risk (owner decisions 2026-11-30): rules that flag risky patterns
-- the moment they happen, hold withdrawals or suspend automatically for
-- high-risk ones, and tell every admin. Staff review flags on the
-- "Fraud and risk" page.
CREATE TABLE risk_rules (
  key VARCHAR(40) PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  severity VARCHAR(8) NOT NULL CHECK (severity IN ('high', 'medium', 'low')),
  action VARCHAR(20) NOT NULL CHECK (action IN ('flag', 'hold_withdrawals', 'suspend')),
  params JSONB NOT NULL DEFAULT '{}',
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0 AND revision < 2147483647),
  updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by_id UUID REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
INSERT INTO risk_rules (key, severity, action, params) VALUES
  ('account_takeover', 'high', 'hold_withdrawals', '{"newDeviceHours":24,"bankChangeHours":24}'),
  ('money_in_out', 'high', 'hold_withdrawals', '{"windowDays":30,"spendPercent":10,"bidOnlyAllowed":2,"bidOnlyWindowDays":90}'),
  ('linked_suspended', 'high', 'suspend', '{}'),
  ('linked_same_lot', 'high', 'flag', '{}'),
  ('many_accounts_device', 'medium', 'flag', '{"accounts":3,"windowDays":90}'),
  ('bid_cancellations', 'low', 'flag', '{"count":3,"windowDays":30}'),
  ('refunds_disputes', 'low', 'flag', '{"count":3,"windowDays":30}');

CREATE TABLE risk_flags (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  rule_key VARCHAR(40) NOT NULL REFERENCES risk_rules(key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  severity VARCHAR(8) NOT NULL CHECK (severity IN ('high', 'medium', 'low')),
  status VARCHAR(12) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'dismissed', 'actioned')),
  auto_action VARCHAR(20) NOT NULL DEFAULT 'none' CHECK (auto_action IN ('none', 'held', 'suspended')),
  dedupe_key VARCHAR(240) NOT NULL UNIQUE,
  related_user_ids UUID[] NOT NULL DEFAULT '{}',
  withdrawal_id UUID REFERENCES withdrawals(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  evidence_ciphertext BYTEA NOT NULL,
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  resolved_at TIMESTAMPTZ(3),
  resolved_by_id UUID REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  resolution_note TEXT,
  CHECK ((status = 'open') = (resolved_at IS NULL))
);
CREATE INDEX risk_flags_queue_idx ON risk_flags (status, severity, created_at DESC, id);
CREATE INDEX risk_flags_user_idx ON risk_flags (user_id, created_at DESC, id);
CREATE INDEX risk_flags_rule_idx ON risk_flags (user_id, rule_key, created_at);

CREATE TABLE risk_account_states (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  watched_at TIMESTAMPTZ(3),
  watched_by_id UUID REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  watch_note TEXT,
  withdrawals_held_at TIMESTAMPTZ(3),
  withdrawals_held_reason TEXT,
  withdrawals_held_flag_id UUID REFERENCES risk_flags(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  suspended_by_rule VARCHAR(40) REFERENCES risk_rules(key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX risk_account_states_watched_idx ON risk_account_states (watched_at DESC, user_id) WHERE watched_at IS NOT NULL;

-- Linking accounts by device, and counting a buyer's recent cancellations.
CREATE INDEX auth_sessions_device_idx ON auth_sessions (device_hash, user_id);
CREATE INDEX bid_cancellation_buyer_time_idx ON bid_cancellation_approvals (buyer_id, created_at);
-- Money in and out: a buyer's credited top-ups and paid invoices by time.
CREATE INDEX payments_user_credited_idx ON payments (user_id, verified_at) WHERE status = 'credited';
CREATE INDEX invoices_user_paid_idx ON invoices (user_id, paid_at) WHERE status = 'paid';

ALTER TABLE staff_activity_events DROP CONSTRAINT staff_activity_events_kind_check;
ALTER TABLE staff_activity_events ADD CONSTRAINT staff_activity_events_kind_check
  CHECK (kind IN ('withdrawal.review', 'bid-cancellation.review', 'support.open',
    'support.reply', 'sale.completed', 'workspace.changed',
    'bidding.paused', 'bidding.resumed', 'risk.flag'));

ALTER TABLE staff_roles DROP CONSTRAINT staff_role_permissions;
ALTER TABLE staff_roles ADD CONSTRAINT staff_role_permissions CHECK(permissions <@ ARRAY['dashboard.view','inventory.read','inventory.write','auctions.manage','pickup.manage','buyers.read','buyers.manage','support.manage','finance.read','refunds.manage','withdrawals.manage','wallet.manage','fees.manage','bids.cancel','audit.read','records.archive','staff.manage','records.purge','setup.manage','setup.read','bids.read','storage.manage','storage.adjust','lots.relist','lots.delete','batches.read','batches.receive','batches.manage','batches.costs','suppliers.read','suppliers.bank','lots.cost','invoices.read','invoices.manage','refunds.request','company.manage','risk.read','risk.manage']::text[] AND revision>0);

-- A held or suspended account's queued withdrawal can go back to review, but
-- only before the transfer worker has attempted it.
CREATE OR REPLACE FUNCTION guard_withdrawal_state() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT (CASE OLD.status
 WHEN 'draft' THEN NEW.status IN ('draft','review','queued','cancelled')
 WHEN 'review' THEN NEW.status IN ('review','queued','rejected','cancelled')
 WHEN 'queued' THEN NEW.status IN ('queued','processing')
   OR (NEW.status = 'review' AND OLD.attempted_at IS NULL AND NEW.attempted_at IS NULL)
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

-- Withdrawals of buyers suspended before this change sat in the transfer
-- queue, unsendable, with their money reserved. Send them to finance review.
UPDATE withdrawals SET status = 'review'
  WHERE status = 'queued' AND attempted_at IS NULL
    AND user_id IN (SELECT id FROM users WHERE status <> 'active');
