-- Email a group of buyers (owner brief, 2026-12-01): drafts, approval for
-- large groups, scheduling in Lagos time, a frozen recipient list and a
-- report per send.

-- Groups larger than this need another admin's approval (setting).
ALTER TABLE buyer_settings ADD COLUMN group_email_approval_over integer NOT NULL DEFAULT 500;
ALTER TABLE buyer_settings ADD CONSTRAINT buyer_settings_group_email_approval_check
  CHECK (group_email_approval_over BETWEEN 1 AND 1000000);

CREATE TABLE saved_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name varchar(60) NOT NULL,
  filters jsonb NOT NULL,
  created_by_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  archived_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX saved_groups_active_name_idx ON saved_groups (lower(name))
  WHERE archived_at IS NULL;

CREATE TABLE email_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind varchar(8) NOT NULL,
  subject varchar(150) NOT NULL,
  message text NOT NULL,
  lot_ids uuid[] NOT NULL DEFAULT '{}',
  button_label varchar(40),
  button_url text,
  filters jsonb NOT NULL,
  saved_group_id uuid REFERENCES saved_groups(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  status varchar(20) NOT NULL DEFAULT 'draft',
  scheduled_for timestamptz(3),
  recipient_count integer,
  excluded jsonb,
  created_by_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  submitted_at timestamptz(3),
  approved_by_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  approved_at timestamptz(3),
  approval_note text,
  cancelled_by_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  started_at timestamptz(3),
  finished_at timestamptz(3),
  revision integer NOT NULL DEFAULT 1,
  idempotency_key uuid NOT NULL UNIQUE,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  CONSTRAINT email_campaigns_kind_check CHECK (kind IN ('service', 'news')),
  CONSTRAINT email_campaigns_status_check CHECK (status IN
    ('draft', 'waiting_approval', 'scheduled', 'sending', 'sent', 'cancelled', 'rejected')),
  CONSTRAINT email_campaigns_message_check CHECK (char_length(message) BETWEEN 1 AND 5000),
  CONSTRAINT email_campaigns_lots_check CHECK (cardinality(lot_ids) <= 6),
  CONSTRAINT email_campaigns_button_check CHECK ((button_label IS NULL) = (button_url IS NULL)),
  CONSTRAINT email_campaigns_revision_check CHECK (revision > 0)
);
CREATE INDEX email_campaigns_recent_idx ON email_campaigns (created_at DESC, id DESC);
CREATE INDEX email_campaigns_due_idx ON email_campaigns (scheduled_for, id)
  WHERE status IN ('scheduled', 'sending');

-- Who a send went to, fixed when sending starts; each buyer once.
CREATE TABLE email_campaign_recipients (
  campaign_id uuid NOT NULL REFERENCES email_campaigns(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  email_id uuid REFERENCES emails(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  PRIMARY KEY (campaign_id, user_id)
);
CREATE INDEX email_campaign_recipients_pending_idx ON email_campaign_recipients (campaign_id, user_id)
  WHERE email_id IS NULL;
CREATE INDEX emails_campaign_status_idx ON emails (campaign_id, status) WHERE campaign_id IS NOT NULL;

-- Filters that look at what buyers bid on and what they still have to collect.
CREATE INDEX IF NOT EXISTS fulfilments_user_open_idx ON fulfilments (user_id)
  WHERE type = 'pickup' AND status IN ('pending', 'booked', 'ready');

-- Admins who can approve are told when a large group email waits for them.
ALTER TABLE staff_activity_events DROP CONSTRAINT staff_activity_events_kind_check;
ALTER TABLE staff_activity_events ADD CONSTRAINT staff_activity_events_kind_check
  CHECK (kind IN ('withdrawal.review', 'bid-cancellation.review', 'support.open',
    'support.reply', 'sale.completed', 'workspace.changed',
    'bidding.paused', 'bidding.resumed', 'risk.flag', 'email-group.review'));
