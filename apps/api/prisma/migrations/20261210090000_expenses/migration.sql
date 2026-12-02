-- Finance part 2 (owner, 2026-12-02): company expenses, categories and
-- monthly budgets. Kept apart from the wallet ledger: nothing here touches
-- buyer money. Budgets start empty; admins fill them in.

CREATE TABLE expense_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(60) NOT NULL CHECK (btrim(name) <> ''),
  active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX expense_categories_name_key ON expense_categories (lower(name));
INSERT INTO expense_categories (name, sort_order) VALUES
  ('Rent', 1), ('Salaries', 2), ('Logistics', 3), ('Marketing', 4),
  ('Utilities and diesel', 5), ('Packaging', 6), ('Software', 7),
  ('Bank and payment fees', 8), ('Other', 9);

CREATE TABLE expense_budgets (
  category_id uuid NOT NULL REFERENCES expense_categories(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  month date NOT NULL CHECK (extract(day FROM month) = 1),
  amount_kobo bigint NOT NULL CHECK (amount_kobo >= 0 AND amount_kobo <= 100000000000),
  updated_by_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  PRIMARY KEY (category_id, month)
);
CREATE INDEX expense_budgets_month_idx ON expense_budgets (month);
CREATE INDEX expense_budgets_updated_by_idx ON expense_budgets (updated_by_id);

CREATE TABLE expenses (
  id uuid PRIMARY KEY,
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0 AND amount_kobo <= 100000000000),
  expense_date date NOT NULL,
  category_id uuid NOT NULL REFERENCES expense_categories(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  location_id uuid REFERENCES locations(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  vendor varchar(120) NOT NULL CHECK (btrim(vendor) <> ''),
  description varchar(300) NOT NULL CHECK (btrim(description) <> ''),
  paid_from varchar(20) NOT NULL CHECK (paid_from IN ('bank_transfer', 'cash', 'company_card', 'other')),
  status varchar(10) NOT NULL CHECK (status IN ('recorded', 'pending', 'rejected', 'voided')),
  needed_approval boolean NOT NULL,
  recorded_by_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  decided_by_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  decided_at timestamptz(3),
  decision_note varchar(500),
  voided_by_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  voided_at timestamptz(3),
  void_reason varchar(500),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  -- Nobody approves or rejects their own expense.
  CONSTRAINT expenses_not_own CHECK (decided_by_id IS NULL OR decided_by_id <> recorded_by_id),
  CONSTRAINT expenses_decision CHECK (
    (decided_by_id IS NULL) = (decided_at IS NULL)
    AND (status <> 'pending' OR decided_by_id IS NULL)
    AND (status <> 'rejected' OR (decided_by_id IS NOT NULL AND decision_note IS NOT NULL))
    AND (needed_approval OR decided_by_id IS NULL)
    AND (status <> 'recorded' OR NOT needed_approval OR decided_by_id IS NOT NULL)),
  CONSTRAINT expenses_void CHECK (
    (status = 'voided') = (voided_by_id IS NOT NULL)
    AND (voided_by_id IS NULL) = (voided_at IS NULL)
    AND (voided_by_id IS NULL OR void_reason IS NOT NULL))
);
CREATE INDEX expenses_date_idx ON expenses (expense_date DESC, id DESC);
CREATE INDEX expenses_status_idx ON expenses (status, created_at, id);
CREATE INDEX expenses_category_date_idx ON expenses (category_id, expense_date);
CREATE INDEX expenses_location_idx ON expenses (location_id) WHERE location_id IS NOT NULL;
CREATE INDEX expenses_recorded_by_idx ON expenses (recorded_by_id);
CREATE INDEX expenses_decided_by_idx ON expenses (decided_by_id) WHERE decided_by_id IS NOT NULL;
CREATE INDEX expenses_voided_by_idx ON expenses (voided_by_id) WHERE voided_by_id IS NOT NULL;

-- History stays: what was spent and who recorded it never change, rows are
-- never deleted, a decision is made once, and rejected or voided is final.
CREATE FUNCTION protect_expense() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE'
    OR (NEW.id, NEW.amount_kobo, NEW.expense_date, NEW.category_id, NEW.location_id,
        NEW.vendor, NEW.description, NEW.paid_from, NEW.needed_approval,
        NEW.recorded_by_id, NEW.created_at)
      IS DISTINCT FROM (OLD.id, OLD.amount_kobo, OLD.expense_date, OLD.category_id,
        OLD.location_id, OLD.vendor, OLD.description, OLD.paid_from,
        OLD.needed_approval, OLD.recorded_by_id, OLD.created_at)
    OR OLD.status IN ('rejected', 'voided')
    OR (OLD.decided_by_id IS NOT NULL
      AND (NEW.decided_by_id, NEW.decided_at, NEW.decision_note)
        IS DISTINCT FROM (OLD.decided_by_id, OLD.decided_at, OLD.decision_note))
    OR (OLD.status = 'recorded' AND NEW.status NOT IN ('recorded', 'voided'))
  THEN RAISE EXCEPTION 'expense history is immutable'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER expenses_protect BEFORE UPDATE OR DELETE ON expenses
  FOR EACH ROW EXECUTE FUNCTION protect_expense();

CREATE TABLE expense_receipts (
  expense_id uuid PRIMARY KEY REFERENCES expenses(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  name varchar(120) NOT NULL,
  content_type varchar(100) NOT NULL CHECK (content_type IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  bytes integer NOT NULL CHECK (bytes > 0 AND bytes <= 5242880),
  content_ciphertext bytea NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now()
);

CREATE TABLE expense_settings (
  id smallint PRIMARY KEY CHECK (id = 1),
  approval_over_kobo bigint NOT NULL DEFAULT 5000000 CHECK (approval_over_kobo >= 0 AND approval_over_kobo <= 100000000000),
  receipt_over_kobo bigint NOT NULL DEFAULT 1000000 CHECK (receipt_over_kobo >= 0 AND receipt_over_kobo <= 100000000000),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_by_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
INSERT INTO expense_settings (id) VALUES (1);

-- See expenses; record them; approve large ones; set budgets, categories and
-- the thresholds. Admins hold them all and hand them out.
ALTER TABLE staff_roles DROP CONSTRAINT staff_role_permissions;
ALTER TABLE staff_roles ADD CONSTRAINT staff_role_permissions CHECK(permissions <@ ARRAY['dashboard.view','inventory.read','inventory.write','auctions.manage','pickup.manage','buyers.read','buyers.manage','support.manage','finance.read','refunds.manage','withdrawals.manage','wallet.manage','fees.manage','bids.cancel','audit.read','records.archive','staff.manage','records.purge','setup.manage','setup.read','bids.read','storage.manage','storage.adjust','lots.relist','lots.delete','batches.read','batches.receive','batches.manage','batches.costs','suppliers.read','suppliers.bank','lots.cost','invoices.read','invoices.manage','refunds.request','company.manage','risk.read','risk.manage','buyers.contact','buyers.export','buyers.email','buyers.email_group','buyers.email_approve','email.templates','expenses.read','expenses.record','expenses.approve','expenses.budget']::text[] AND revision>0);

-- Approvers hear when an expense waits for them.
ALTER TABLE staff_activity_events DROP CONSTRAINT staff_activity_events_kind_check;
ALTER TABLE staff_activity_events ADD CONSTRAINT staff_activity_events_kind_check
  CHECK (kind IN ('withdrawal.review', 'bid-cancellation.review', 'support.open',
    'support.reply', 'sale.completed', 'workspace.changed',
    'bidding.paused', 'bidding.resumed', 'risk.flag', 'email-group.review',
    'system.disk', 'expense.review'));
