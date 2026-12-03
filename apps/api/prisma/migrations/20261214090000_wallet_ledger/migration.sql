-- Finance › Wallets and ledger (owner mockups, 2026-12-03).
--
-- ledger_journals: one read row per ledger journal, written by the ledger
-- service in the same transaction as the journal. It carries the short entry
-- number staff quote ("LE-1000123"), the plain type, who made it, the record
-- it belongs to, the amount as staff read it and the wallet's balances right
-- after it. Rows are immutable like the ledger itself.
--
-- wallet_balances: a cached balance per wallet, updated only by the ledger
-- service in the same transaction as each entry. Balances are still derived
-- from entries; the hourly integrity check compares the two.

CREATE SEQUENCE ledger_journal_seq START 1000001;

CREATE TABLE ledger_journals (
  transaction_id uuid PRIMARY KEY
    REFERENCES ledger_transactions(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  seq bigint NOT NULL DEFAULT nextval('ledger_journal_seq'),
  wallet_id uuid REFERENCES wallets(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_at timestamptz(3) NOT NULL,
  kind varchar(12) NOT NULL,
  made_by varchar(12) NOT NULL,
  subject_id uuid,
  amount_kobo bigint NOT NULL,
  available_after_kobo bigint,
  held_after_kobo bigint,
  CONSTRAINT ledger_journals_seq_key UNIQUE (seq),
  CONSTRAINT ledger_journals_kind_check CHECK (kind IN ('topup', 'hold',
    'release', 'win', 'refund', 'withdrawal', 'storage', 'correction')),
  CONSTRAINT ledger_journals_made_by_check CHECK (made_by IN ('paystack',
    'bid_engine', 'lot_close', 'storage_job', 'staff', 'buyer', 'system')),
  CONSTRAINT ledger_journals_after_check CHECK (
    (wallet_id IS NULL AND available_after_kobo IS NULL AND held_after_kobo IS NULL)
    OR (wallet_id IS NOT NULL AND available_after_kobo >= 0 AND held_after_kobo >= 0)
    -- Backfilled rows whose order can't be proven (see below) store none.
    OR (wallet_id IS NOT NULL AND available_after_kobo IS NULL AND held_after_kobo IS NULL))
);
ALTER SEQUENCE ledger_journal_seq OWNED BY ledger_journals.seq;
CREATE INDEX ledger_journals_wallet_idx ON ledger_journals (wallet_id, seq);
CREATE INDEX ledger_journals_kind_idx ON ledger_journals (kind, seq);
CREATE INDEX ledger_journals_made_by_idx ON ledger_journals (made_by, seq);
CREATE INDEX ledger_journals_created_idx ON ledger_journals (created_at, seq);
CREATE INDEX ledger_journals_subject_idx ON ledger_journals (subject_id)
  WHERE subject_id IS NOT NULL;
CREATE TRIGGER ledger_journals_immutable BEFORE UPDATE OR DELETE ON ledger_journals
  FOR EACH ROW EXECUTE FUNCTION reject_ledger_mutation();

-- Backfill existing journals by created_at, then ctid. created_at is when a
-- database transaction began, not when it took the wallet lock, so two
-- journals on one wallet can be out of order (and ctid is not reliable after
-- a dump/restore). Balances-after are display only: where a running sum
-- would go below zero the order is wrong, so that row stores none rather
-- than a false figure. The cached balances below are exact sums either way.
-- The type rules mirror classifyLedgerJournal() in packages/shared/src/ledger-explorer.ts.
INSERT INTO ledger_journals (transaction_id, seq, wallet_id, created_at, kind,
  made_by, subject_id, amount_kobo, available_after_kobo, held_after_kobo)
SELECT transaction_id, seq, wallet_id, created_at, kind, made_by, subject_id,
  amount_kobo,
  CASE WHEN run_available >= 0 AND run_held >= 0 THEN run_available END,
  CASE WHEN run_available >= 0 AND run_held >= 0 THEN run_held END
FROM (SELECT
  t.id AS transaction_id,
  1000000 + row_number() OVER (ORDER BY t.created_at, t.ctid) AS seq,
  t.wallet_id,
  t.created_at,
  CASE
    WHEN t.reference LIKE 'auction-storage-%' OR t.type = 'storage_receipt' THEN 'storage'
    WHEN t.reference LIKE 'withdraw:%' THEN 'withdrawal'
    WHEN t.reference LIKE 'paystack:%' OR t.reference LIKE 'purchase:credit:%' THEN 'topup'
    WHEN t.reference LIKE 'purchase:debit:%' THEN 'win'
    WHEN t.reference LIKE 'storage:%' THEN 'storage'
    WHEN t.reference LIKE 'staff-refund:%' THEN 'refund'
    WHEN t.reference LIKE 'correction:%' THEN 'correction'
    WHEN t.operation = 'topup' THEN 'topup'
    WHEN t.operation = 'hold' THEN 'hold'
    WHEN t.operation = 'release' THEN 'release'
    WHEN t.operation IN ('capture', 'debit') THEN 'win'
    WHEN t.operation = 'refund' THEN 'refund'
    WHEN t.operation = 'payout' THEN 'withdrawal'
    ELSE 'correction'
  END AS kind,
  CASE
    WHEN t.reference LIKE 'auction-storage-%' THEN 'paystack'
    WHEN t.reference LIKE 'withdraw:hold:%' OR t.reference LIKE 'withdraw:cancel:%' THEN 'buyer'
    WHEN t.reference LIKE 'withdraw:reverse:%' THEN 'paystack'
    WHEN t.reference LIKE 'withdraw:%' THEN 'staff'
    WHEN t.reference LIKE 'paystack:%' OR t.reference LIKE 'purchase:credit:%' THEN 'paystack'
    WHEN t.reference LIKE 'purchase:debit:%' THEN 'buyer'
    WHEN t.reference LIKE 'storage:%' THEN 'storage_job'
    WHEN t.reference LIKE 'staff-refund:%' OR t.reference LIKE 'correction:%' THEN 'staff'
    WHEN t.reference LIKE 'settlement:%' THEN 'lot_close'
    WHEN t.reference LIKE 'bid-cancel:%' OR t.reference LIKE 'rebid:%' THEN 'staff'
    WHEN t.reference LIKE 'bid:%' OR t.reference LIKE 'prebid:%' THEN 'bid_engine'
    ELSE 'system'
  END AS made_by,
  CASE
    WHEN t.reference ~* '^(withdraw:[a-z]+|purchase:(credit|debit)|storage:[a-z]+|bid:[a-z]+):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(:|$)'
      THEN split_part(t.reference, ':', 3)::uuid
    WHEN t.reference ~* '^(staff-refund|correction|settlement|bid-cancel|rebid):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(:|$)'
      THEN split_part(t.reference, ':', 2)::uuid
  END AS subject_id,
  CASE
    WHEN t.operation = 'capture' THEN -t.amount_kobo
    WHEN t.available_delta_kobo IS NOT NULL THEN t.available_delta_kobo
    WHEN t.amount_kobo IS NOT NULL THEN t.amount_kobo
    ELSE (SELECT coalesce(sum(e.amount_kobo), 0) FROM ledger_entries e
          WHERE e.transaction_id = t.id AND e.side = 'debit')
  END AS amount_kobo,
  CASE WHEN t.wallet_id IS NOT NULL THEN sum(coalesce(t.available_delta_kobo, 0))
    OVER (PARTITION BY t.wallet_id ORDER BY t.created_at, t.ctid ROWS UNBOUNDED PRECEDING) END
    AS run_available,
  CASE WHEN t.wallet_id IS NOT NULL THEN sum(coalesce(t.held_delta_kobo, 0))
    OVER (PARTITION BY t.wallet_id ORDER BY t.created_at, t.ctid ROWS UNBOUNDED PRECEDING) END
    AS run_held
FROM ledger_transactions t) backfill;
SELECT setval('ledger_journal_seq',
  greatest((SELECT max(seq) FROM ledger_journals), 1000000));

CREATE TABLE wallet_balances (
  wallet_id uuid PRIMARY KEY
    REFERENCES wallets(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  available_kobo bigint NOT NULL CHECK (available_kobo >= 0),
  held_kobo bigint NOT NULL CHECK (held_kobo >= 0),
  updated_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE TRIGGER wallet_balances_no_delete BEFORE DELETE ON wallet_balances
  FOR EACH ROW EXECUTE FUNCTION reject_ledger_mutation();
INSERT INTO wallet_balances (wallet_id, available_kobo, held_kobo)
SELECT w.id,
  coalesce(sum(CASE WHEN a.kind = 'available' THEN CASE WHEN e.side = 'credit'
    THEN e.amount_kobo ELSE -e.amount_kobo END END), 0),
  coalesce(sum(CASE WHEN a.kind = 'held' THEN CASE WHEN e.side = 'credit'
    THEN e.amount_kobo ELSE -e.amount_kobo END END), 0)
FROM wallets w
LEFT JOIN ledger_accounts a ON a.wallet_id = w.id
LEFT JOIN ledger_entries e ON e.account_id = a.id
GROUP BY w.id;
-- "Wallets with money" without scanning every wallet.
CREATE INDEX wallet_balances_funded_idx ON wallet_balances (wallet_id)
  WHERE available_kobo + held_kobo > 0;

-- The customer wallet float, refreshed every minute from wallet_balances. A
-- single row updated on every entry would make every bid wait for it.
CREATE TABLE ledger_float (
  id smallint PRIMARY KEY CHECK (id = 1),
  available_kobo bigint NOT NULL,
  held_kobo bigint NOT NULL,
  wallets_total integer NOT NULL,
  wallets_with_money integer NOT NULL,
  refreshed_at timestamptz(3) NOT NULL
);

-- Retried requests the ledger answered from the first result ("duplicates
-- safely ignored"). One row per retry, so retries never queue behind a
-- shared counter; old rows can be pruned.
CREATE TABLE ledger_replays (
  id bigserial PRIMARY KEY,
  at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX ledger_replays_at_idx ON ledger_replays (at);

-- Hourly integrity checks and the "Run now" button.
CREATE TABLE ledger_integrity_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ok boolean NOT NULL,
  checks jsonb NOT NULL,
  trigger varchar(8) NOT NULL CHECK (trigger IN ('schedule', 'manual')),
  requested_by_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  started_at timestamptz(3) NOT NULL,
  finished_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX ledger_integrity_runs_recent_idx ON ledger_integrity_runs (finished_at DESC);

-- A failed check tells admins and finance in the staff bell.
ALTER TABLE staff_activity_events DROP CONSTRAINT staff_activity_events_kind_check;
ALTER TABLE staff_activity_events ADD CONSTRAINT staff_activity_events_kind_check
  CHECK (kind IN ('withdrawal.review', 'bid-cancellation.review', 'support.open',
    'support.reply', 'sale.completed', 'workspace.changed',
    'bidding.paused', 'bidding.resumed', 'risk.flag', 'email-group.review',
    'system.disk', 'expense.review', 'reconciliation.exceptions',
    'ledger.integrity'));

-- Read one buyer's wallet page (support and ops managers answer questions
-- with it); finance.read still covers everything in Finance.
ALTER TABLE staff_roles DROP CONSTRAINT staff_role_permissions;
ALTER TABLE staff_roles ADD CONSTRAINT staff_role_permissions CHECK(permissions <@ ARRAY['dashboard.view','inventory.read','inventory.write','auctions.manage','pickup.manage','buyers.read','buyers.manage','support.manage','finance.read','refunds.manage','withdrawals.manage','wallet.manage','fees.manage','bids.cancel','audit.read','records.archive','staff.manage','records.purge','setup.manage','setup.read','bids.read','storage.manage','storage.adjust','lots.relist','lots.delete','batches.read','batches.receive','batches.manage','batches.costs','suppliers.read','suppliers.bank','lots.cost','invoices.read','invoices.manage','refunds.request','company.manage','risk.read','risk.manage','buyers.contact','buyers.export','buyers.email','buyers.email_group','buyers.email_approve','email.templates','expenses.read','expenses.record','expenses.approve','expenses.budget','reconciliation.manage','wallets.read']::text[] AND revision>0);
UPDATE staff_roles SET permissions = array_append(permissions, 'wallets.read')
  WHERE built_in AND key IN ('admin', 'manager', 'support', 'finance')
  AND NOT ('wallets.read' = ANY (permissions));
