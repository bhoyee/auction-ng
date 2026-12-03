-- Finance part 4 (owner, 2026-12-03): daily Paystack reconciliation. One row
-- per Lagos day and one per problem found. Nothing here moves money: a
-- missing credit is applied through the normal verified webhook path.

CREATE TABLE reconciliation_days (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  day date NOT NULL UNIQUE,
  status varchar(8) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'matched', 'closed')),
  checked_at timestamptz(3),
  paystack_in_count integer NOT NULL DEFAULT 0 CHECK (paystack_in_count >= 0),
  paystack_in_kobo bigint NOT NULL DEFAULT 0 CHECK (paystack_in_kobo >= 0),
  ours_in_kobo bigint NOT NULL DEFAULT 0 CHECK (ours_in_kobo >= 0),
  paystack_out_count integer NOT NULL DEFAULT 0 CHECK (paystack_out_count >= 0),
  paystack_out_kobo bigint NOT NULL DEFAULT 0 CHECK (paystack_out_kobo >= 0),
  ours_out_kobo bigint NOT NULL DEFAULT 0 CHECK (ours_out_kobo >= 0),
  open_exceptions integer NOT NULL DEFAULT 0 CHECK (open_exceptions >= 0),
  open_kobo bigint NOT NULL DEFAULT 0 CHECK (open_kobo >= 0),
  closed_by_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  closed_at timestamptz(3),
  close_note varchar(500),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  -- A day closes only after a check, with nothing left open.
  CONSTRAINT reconciliation_days_closed CHECK (
    (status = 'closed') = (closed_at IS NOT NULL)
    AND (closed_at IS NULL) = (closed_by_id IS NULL)
    AND (status <> 'closed' OR (open_exceptions = 0 AND checked_at IS NOT NULL))
    AND (status <> 'matched' OR open_exceptions = 0))
);
CREATE INDEX reconciliation_days_status_idx ON reconciliation_days (status, day);
CREATE INDEX reconciliation_days_closed_by_idx ON reconciliation_days (closed_by_id);

CREATE TABLE reconciliation_exceptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  day date NOT NULL REFERENCES reconciliation_days(day) ON DELETE RESTRICT ON UPDATE RESTRICT,
  reference varchar(160) NOT NULL CHECK (btrim(reference) <> ''),
  direction varchar(3) NOT NULL CHECK (direction IN ('in', 'out')),
  source varchar(12) NOT NULL CHECK (source IN ('topup', 'buy_now', 'storage', 'withdrawal')),
  kind varchar(20) NOT NULL CHECK (kind IN ('missing_ours', 'missing_paystack', 'amount', 'other')),
  reason varchar(300) NOT NULL,
  paystack_kobo bigint CHECK (paystack_kobo >= 0),
  ours_kobo bigint CHECK (ours_kobo >= 0),
  user_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  status varchar(10) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'cleared', 'explained', 'credited')),
  note varchar(500),
  resolved_by_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  resolved_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  CONSTRAINT reconciliation_exceptions_resolution CHECK (
    (status = 'open') = (resolved_at IS NULL)
    AND (status <> 'explained' OR (note IS NOT NULL AND resolved_by_id IS NOT NULL))
    AND (status <> 'credited' OR (resolved_by_id IS NOT NULL AND direction = 'in'))),
  UNIQUE (day, reference, kind)
);
CREATE INDEX reconciliation_exceptions_day_idx ON reconciliation_exceptions (day, status, id);
CREATE INDEX reconciliation_exceptions_status_idx ON reconciliation_exceptions (status, day);
CREATE INDEX reconciliation_exceptions_user_idx ON reconciliation_exceptions (user_id);
CREATE INDEX reconciliation_exceptions_resolver_idx ON reconciliation_exceptions (resolved_by_id);

-- A closed day is frozen: its exceptions can't change, and the day itself
-- only changes by being reopened.
CREATE FUNCTION reconciliation_closed_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'reconciliation_days' THEN
    IF OLD.status = 'closed' AND NEW.status = 'closed' THEN
      RAISE EXCEPTION 'A closed reconciliation day cannot change.';
    END IF;
    RETURN NEW;
  END IF;
  -- Both days: a row may neither leave nor join a closed day.
  IF EXISTS (SELECT 1 FROM reconciliation_days d
              WHERE d.day IN (NEW.day, OLD.day) AND d.status = 'closed') THEN
    RAISE EXCEPTION 'A closed reconciliation day cannot change.';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER reconciliation_days_closed_guard BEFORE UPDATE ON reconciliation_days
  FOR EACH ROW EXECUTE FUNCTION reconciliation_closed_guard();
CREATE TRIGGER reconciliation_exceptions_closed_guard BEFORE INSERT OR UPDATE OR DELETE ON reconciliation_exceptions
  FOR EACH ROW EXECUTE FUNCTION reconciliation_closed_guard();

-- Lookups by date for our side of the match.
CREATE INDEX IF NOT EXISTS payments_reconcile_idx ON payments (provider, status, verified_at);
CREATE INDEX IF NOT EXISTS purchases_credited_idx ON purchases (credited_at) WHERE credited_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS pickup_storage_payments_verified_idx ON pickup_storage_payments (verified_at) WHERE verified_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS withdrawals_attempted_idx ON withdrawals (attempted_at) WHERE attempted_at IS NOT NULL;

-- Admins hear when a day has payments that don't match.
ALTER TABLE staff_activity_events DROP CONSTRAINT staff_activity_events_kind_check;
ALTER TABLE staff_activity_events ADD CONSTRAINT staff_activity_events_kind_check
  CHECK (kind IN ('withdrawal.review', 'bid-cancellation.review', 'support.open',
    'support.reply', 'sale.completed', 'workspace.changed',
    'bidding.paused', 'bidding.resumed', 'risk.flag', 'email-group.review',
    'system.disk', 'expense.review', 'reconciliation.exceptions'));

ALTER TABLE staff_roles DROP CONSTRAINT staff_role_permissions;
ALTER TABLE staff_roles ADD CONSTRAINT staff_role_permissions CHECK(permissions <@ ARRAY['dashboard.view','inventory.read','inventory.write','auctions.manage','pickup.manage','buyers.read','buyers.manage','support.manage','finance.read','refunds.manage','withdrawals.manage','wallet.manage','fees.manage','bids.cancel','audit.read','records.archive','staff.manage','records.purge','setup.manage','setup.read','bids.read','storage.manage','storage.adjust','lots.relist','lots.delete','batches.read','batches.receive','batches.manage','batches.costs','suppliers.read','suppliers.bank','lots.cost','invoices.read','invoices.manage','refunds.request','company.manage','risk.read','risk.manage','buyers.contact','buyers.export','buyers.email','buyers.email_group','buyers.email_approve','email.templates','expenses.read','expenses.record','expenses.approve','expenses.budget','reconciliation.manage']::text[] AND revision>0);
