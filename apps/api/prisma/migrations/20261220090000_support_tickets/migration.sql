-- Support tickets (owner brief 2026-12-05, mockups admin-support-inbox.png and
-- admin-tickets.png). Every conversation is a ticket with a detailed state,
-- channel, priority, category, team and SLA. The older status and mode columns
-- stay, kept in step with the state by a check, so installed apps and existing
-- queries keep their meaning.

CREATE TABLE support_teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key varchar(40) NOT NULL UNIQUE CHECK (key ~ '^[a-z][a-z0-9-]{1,39}$'),
  name varchar(80) NOT NULL CHECK (btrim(name) <> ''),
  created_at timestamptz(3) NOT NULL DEFAULT now()
);
INSERT INTO support_teams (key, name) VALUES ('support', 'Support');

CREATE TABLE support_categories (
  key varchar(24) PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9_]{1,23}$'),
  label varchar(60) NOT NULL CHECK (btrim(label) <> ''),
  sort integer NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true
);
INSERT INTO support_categories (key, label, sort) VALUES
  ('topup', 'Top-up', 10), ('refund', 'Refund', 20), ('pickup', 'Pickup', 30),
  ('delivery', 'Delivery', 40), ('condition', 'Item condition', 50),
  ('bidding', 'Bidding', 60), ('account', 'Account', 70),
  ('withdrawal', 'Withdrawal', 80), ('other', 'Other', 90);

-- One row of settings. Times are minutes after midnight in Lagos; SLAs are
-- minutes of support time.
CREATE TABLE support_settings (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  opens_minute integer NOT NULL DEFAULT 480 CHECK (opens_minute BETWEEN 0 AND 1439),
  closes_minute integer NOT NULL DEFAULT 1200 CHECK (closes_minute BETWEEN 1 AND 1440),
  open_days smallint[] NOT NULL DEFAULT ARRAY[0,1,2,3,4,5,6]::smallint[]
    CHECK (open_days <@ ARRAY[0,1,2,3,4,5,6]::smallint[] AND cardinality(open_days) BETWEEN 1 AND 7),
  chat_first_reply_minutes integer NOT NULL DEFAULT 5 CHECK (chat_first_reply_minutes BETWEEN 1 AND 1440),
  ticket_first_reply_minutes integer NOT NULL DEFAULT 120 CHECK (ticket_first_reply_minutes BETWEEN 1 AND 10080),
  next_reply_minutes integer NOT NULL DEFAULT 240 CHECK (next_reply_minutes BETWEEN 1 AND 10080),
  default_chat_limit integer NOT NULL DEFAULT 4 CHECK (default_chat_limit BETWEEN 1 AND 20),
  auto_close_hours integer NOT NULL DEFAULT 72 CHECK (auto_close_hours BETWEEN 1 AND 720),
  away_after_minutes integer NOT NULL DEFAULT 10 CHECK (away_after_minutes BETWEEN 1 AND 240),
  updated_by_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  CHECK (opens_minute < closes_minute)
);
INSERT INTO support_settings (id) VALUES (1);

-- Each agent's chosen status, chat limit and place in the round-robin.
CREATE TABLE support_agents (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  team_id uuid NOT NULL REFERENCES support_teams(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  presence varchar(8) NOT NULL DEFAULT 'offline' CHECK (presence IN ('online', 'away', 'offline')),
  chat_limit integer NOT NULL DEFAULT 4 CHECK (chat_limit BETWEEN 1 AND 20),
  sound boolean NOT NULL DEFAULT true,
  last_active_at timestamptz(3),
  last_assigned_at timestamptz(3),
  updated_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX support_agents_team_presence_idx ON support_agents (team_id, presence, last_assigned_at);

ALTER TABLE support_conversations
  ADD COLUMN state varchar(16),
  ADD COLUMN ticket_no bigint,
  ADD COLUMN channel varchar(12) NOT NULL DEFAULT 'live_chat' CHECK (channel IN ('live_chat', 'email', 'ticket')),
  ADD COLUMN priority varchar(8) NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  ADD COLUMN category_key varchar(24) REFERENCES support_categories(key) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD COLUMN team_id uuid REFERENCES support_teams(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD COLUMN tags varchar(32)[] NOT NULL DEFAULT ARRAY[]::varchar(32)[] CHECK (cardinality(tags) <= 10),
  ADD COLUMN waiting_since timestamptz(3),
  ADD COLUMN handed_over_at timestamptz(3),
  ADD COLUMN sla_first_due_at timestamptz(3),
  ADD COLUMN sla_next_due_at timestamptz(3),
  ADD COLUMN first_replied_at timestamptz(3),
  ADD COLUMN solved_at timestamptz(3),
  ADD COLUMN closed_at timestamptz(3),
  ADD COLUMN snoozed_until timestamptz(3),
  ADD COLUMN last_message_at timestamptz(3),
  ADD COLUMN sla_breached_at timestamptz(3),
  ADD COLUMN rating smallint CHECK (rating BETWEEN 1 AND 5),
  ADD COLUMN rating_comment_ciphertext bytea,
  ADD COLUMN rated_at timestamptz(3),
  ADD CONSTRAINT support_conversations_rated CHECK ((rating IS NULL) = (rated_at IS NULL) AND (rating IS NOT NULL OR rating_comment_ciphertext IS NULL));

-- Existing conversations: same meaning, in the new words.
UPDATE support_conversations SET state = CASE
    WHEN status = 'resolved' AND updated_at < now() - interval '72 hours' THEN 'closed'
    WHEN status = 'resolved' THEN 'solved'
    WHEN status = 'in_progress' THEN 'open'
    WHEN mode = 'human' THEN 'waiting'
    ELSE 'assistant' END,
  category_key = CASE topic
    WHEN 'payments' THEN 'topup' WHEN 'wallet' THEN 'topup'
    WHEN 'withdrawals' THEN 'withdrawal' WHEN 'pickup' THEN 'pickup'
    WHEN 'condition' THEN 'condition' WHEN 'bidding' THEN 'bidding'
    WHEN 'account' THEN 'account' ELSE 'other' END,
  team_id = (SELECT id FROM support_teams WHERE key = 'support'),
  last_message_at = updated_at;
UPDATE support_conversations SET
  solved_at = CASE WHEN state IN ('solved', 'closed') THEN updated_at END,
  closed_at = CASE WHEN state = 'closed' THEN updated_at END,
  waiting_since = CASE WHEN state = 'waiting' THEN updated_at END,
  handed_over_at = CASE WHEN mode = 'human' THEN created_at END;

CREATE SEQUENCE support_ticket_no_seq START 1;
UPDATE support_conversations c SET ticket_no = n.no FROM (
  SELECT id, row_number() OVER (ORDER BY created_at, id) AS no FROM support_conversations
) n WHERE n.id = c.id;
SELECT setval('support_ticket_no_seq', GREATEST((SELECT max(ticket_no) FROM support_conversations), 0) + 1, false);
ALTER TABLE support_conversations
  ALTER COLUMN ticket_no SET DEFAULT nextval('support_ticket_no_seq'),
  ALTER COLUMN ticket_no SET NOT NULL,
  ALTER COLUMN state SET DEFAULT 'assistant',
  ALTER COLUMN last_message_at SET DEFAULT now(),
  ALTER COLUMN last_message_at SET NOT NULL,
  ALTER COLUMN state SET NOT NULL,
  ADD CONSTRAINT support_conversations_ticket_no_key UNIQUE (ticket_no),
  ADD CONSTRAINT support_conversations_state_check CHECK (state IN
    ('assistant', 'waiting', 'open', 'waiting_buyer', 'snoozed', 'solved', 'closed')),
  -- The older columns always say the same thing as the state.
  ADD CONSTRAINT support_conversations_state_legacy CHECK (
    (state = 'assistant' AND status = 'open' AND mode = 'assistant') OR
    (state = 'waiting' AND status = 'open' AND mode = 'human') OR
    (state IN ('open', 'waiting_buyer', 'snoozed') AND status = 'in_progress' AND mode = 'human') OR
    (state IN ('solved', 'closed') AND status = 'resolved')),
  ADD CONSTRAINT support_conversations_snooze CHECK ((state = 'snoozed') = (snoozed_until IS NOT NULL)),
  ADD CONSTRAINT support_conversations_closed CHECK ((state = 'closed') = (closed_at IS NOT NULL)),
  ADD CONSTRAINT support_conversations_tags CHECK (array_position(tags, '') IS NULL);
ALTER SEQUENCE support_ticket_no_seq OWNED BY support_conversations.ticket_no;

-- Older code (bid cancellation, invoice disputes) still writes status and
-- mode; newer code writes state. Whichever changed, fill in the other.
CREATE FUNCTION sync_support_state() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.state IS NOT DISTINCT FROM OLD.state
     AND (NEW.status IS DISTINCT FROM OLD.status OR NEW.mode IS DISTINCT FROM OLD.mode) THEN
    NEW.state := CASE
      WHEN NEW.status = 'resolved' AND OLD.state IN ('solved', 'closed') THEN OLD.state
      WHEN NEW.status = 'resolved' THEN 'solved'
      WHEN NEW.status = 'in_progress' AND OLD.state IN ('open', 'waiting_buyer', 'snoozed') THEN OLD.state
      WHEN NEW.status = 'in_progress' THEN 'open'
      WHEN NEW.mode = 'human' THEN 'waiting'
      ELSE 'assistant' END;
  ELSIF TG_OP = 'INSERT' AND NEW.state = 'assistant'
     AND (NEW.status <> 'open' OR NEW.mode <> 'assistant') THEN
    -- Older code inserts with status and mode only, leaving the default state.
    NEW.state := CASE NEW.status WHEN 'resolved' THEN 'solved' WHEN 'in_progress' THEN 'open'
      ELSE CASE WHEN NEW.mode = 'human' THEN 'waiting' ELSE 'assistant' END END;
  END IF;
  IF NEW.state = 'assistant' THEN NEW.status := 'open'; NEW.mode := 'assistant';
  ELSIF NEW.state = 'waiting' THEN NEW.status := 'open'; NEW.mode := 'human';
  ELSIF NEW.state IN ('open', 'waiting_buyer', 'snoozed') THEN NEW.status := 'in_progress'; NEW.mode := 'human';
  ELSE NEW.status := 'resolved';
  END IF;
  IF NEW.state <> 'snoozed' THEN NEW.snoozed_until := NULL; END IF;
  -- Reply clocks run only while a person owes the buyer a reply.
  IF NEW.state IN ('assistant', 'waiting_buyer', 'snoozed', 'solved', 'closed') THEN
    NEW.sla_first_due_at := NULL; NEW.sla_next_due_at := NULL;
  END IF;
  IF NEW.state = 'closed' THEN NEW.closed_at := COALESCE(NEW.closed_at, now()); ELSE NEW.closed_at := NULL; END IF;
  IF NEW.state IN ('solved', 'closed') THEN NEW.solved_at := COALESCE(NEW.solved_at, now()); ELSE NEW.solved_at := NULL; END IF;
  IF NEW.state = 'waiting' THEN NEW.waiting_since := COALESCE(NEW.waiting_since, now()); ELSE NEW.waiting_since := NULL; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER support_state_sync BEFORE INSERT OR UPDATE ON support_conversations
  FOR EACH ROW EXECUTE FUNCTION sync_support_state();

CREATE INDEX support_conversations_inbox_idx ON support_conversations (state, assignee_id, last_message_at DESC, id);
CREATE INDEX support_conversations_sla_idx ON support_conversations (sla_first_due_at) WHERE sla_first_due_at IS NOT NULL;
CREATE INDEX support_conversations_next_sla_idx ON support_conversations (sla_next_due_at) WHERE sla_next_due_at IS NOT NULL;
CREATE INDEX support_conversations_snooze_idx ON support_conversations (snoozed_until) WHERE snoozed_until IS NOT NULL;
CREATE INDEX support_conversations_solved_idx ON support_conversations (solved_at) WHERE state = 'solved';
CREATE INDEX support_conversations_category_idx ON support_conversations (category_key, state);

-- What happened to a ticket, for its history and reports (never the text).
CREATE TABLE support_ticket_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES support_conversations(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  type varchar(24) NOT NULL CHECK (type IN ('created', 'state', 'assigned', 'transferred',
    'priority', 'category', 'tags', 'snoozed', 'sla_breached', 'first_reply', 'reopened', 'closed')),
  actor_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  request_key uuid,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  UNIQUE (conversation_id, request_key)
);
CREATE INDEX support_ticket_events_conversation_idx ON support_ticket_events (conversation_id, created_at);
CREATE INDEX support_ticket_events_type_idx ON support_ticket_events (type, created_at);
CREATE INDEX support_ticket_events_actor_idx ON support_ticket_events (actor_id);

-- Team leads (ops managers by default) assign, transfer and change settings.
ALTER TABLE staff_roles DROP CONSTRAINT staff_role_permissions;
ALTER TABLE staff_roles ADD CONSTRAINT staff_role_permissions CHECK(permissions <@ ARRAY['dashboard.view','inventory.read','inventory.write','auctions.manage','pickup.manage','buyers.read','buyers.manage','support.manage','finance.read','refunds.manage','withdrawals.manage','wallet.manage','fees.manage','bids.cancel','audit.read','records.archive','staff.manage','records.purge','setup.manage','setup.read','bids.read','storage.manage','storage.adjust','lots.relist','lots.delete','batches.read','batches.receive','batches.manage','batches.costs','suppliers.read','suppliers.bank','lots.cost','invoices.read','invoices.manage','refunds.request','company.manage','risk.read','risk.manage','buyers.contact','buyers.export','buyers.email','buyers.email_group','buyers.email_approve','email.templates','expenses.read','expenses.record','expenses.approve','expenses.budget','reconciliation.manage','wallets.read','wallets.freeze','support.lead']::text[] AND revision>0);
UPDATE staff_roles SET permissions = array_append(permissions, 'support.lead')
  WHERE built_in AND key IN ('admin', 'manager')
  AND NOT ('support.lead' = ANY (permissions));
UPDATE staff_roles SET permissions = array_append(permissions, 'support.manage')
  WHERE built_in AND key = 'manager'
  AND NOT ('support.manage' = ANY (permissions));

-- Past-SLA alerts go to team leads (and admins for High and Urgent).
ALTER TABLE staff_activity_events DROP CONSTRAINT staff_activity_events_kind_check;
ALTER TABLE staff_activity_events ADD CONSTRAINT staff_activity_events_kind_check
  CHECK (kind IN ('withdrawal.review', 'bid-cancellation.review', 'support.open',
    'support.reply', 'sale.completed', 'workspace.changed',
    'bidding.paused', 'bidding.resumed', 'risk.flag', 'email-group.review',
    'system.disk', 'expense.review', 'reconciliation.exceptions', 'ledger.integrity',
    'refund.review', 'withdrawal.failed', 'payouts.low_balance',
    'reconciliation.failed', 'reconciliation.weekly', 'support.sla'));

-- Newer code changes only state; the bell events must still fire.
DROP TRIGGER staff_support_event ON support_conversations;
CREATE TRIGGER staff_support_event AFTER INSERT OR UPDATE OF state, mode, status, bid_cancellation_fee_consent_at
  ON support_conversations FOR EACH ROW EXECUTE FUNCTION capture_staff_activity();
