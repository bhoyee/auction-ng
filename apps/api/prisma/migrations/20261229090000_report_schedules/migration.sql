-- Insights › Reports part 4 (2026-12-11): scheduled email reports. Only admin
-- accounts receive them, plus addresses an admin adds (owner decision).
CREATE TABLE report_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  report varchar(24) NOT NULL,
  query jsonb NOT NULL,
  formats text[] NOT NULL CHECK (
    cardinality(formats) BETWEEN 1 AND 2 AND formats <@ ARRAY['pdf', 'xlsx']::text[]
  ),
  frequency varchar(8) NOT NULL CHECK (frequency IN ('daily', 'weekly', 'monthly')),
  send_hour smallint NOT NULL CHECK (send_hour BETWEEN 0 AND 23),
  weekday smallint CHECK (weekday BETWEEN 1 AND 7),
  month_day smallint CHECK (month_day BETWEEN 1 AND 28),
  status varchar(8) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'deleted')),
  paused_reason varchar(200),
  next_run_at timestamptz(3) NOT NULL,
  last_run_at timestamptz(3),
  last_status varchar(12) CHECK (last_status IN ('sent', 'partly_sent', 'failed')),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  CONSTRAINT report_schedules_timing CHECK (
    (frequency = 'daily' AND weekday IS NULL AND month_day IS NULL) OR
    (frequency = 'weekly' AND weekday IS NOT NULL AND month_day IS NULL) OR
    (frequency = 'monthly' AND weekday IS NULL AND month_day IS NOT NULL)
  )
);
CREATE INDEX report_schedules_due_idx ON report_schedules (status, next_run_at);
CREATE INDEX report_schedules_list_idx ON report_schedules (created_at DESC, id);

-- An admin account (user_id) or an address an admin added (email_*).
-- Removing a recipient keeps the row (removed_at) so send history stays whole.
CREATE TABLE report_schedule_recipients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  schedule_id uuid NOT NULL REFERENCES report_schedules(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  user_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  email_ciphertext bytea,
  email_hash varchar(64),
  added_by_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  removed_at timestamptz(3),
  removed_reason varchar(16) CHECK (removed_reason IN ('removed', 'unsubscribed')),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  CONSTRAINT report_schedule_recipients_one_kind CHECK (
    (user_id IS NOT NULL AND email_ciphertext IS NULL AND email_hash IS NULL) OR
    (user_id IS NULL AND email_ciphertext IS NOT NULL AND email_hash IS NOT NULL)
  )
);
CREATE UNIQUE INDEX report_schedule_recipients_user_key ON report_schedule_recipients (schedule_id, user_id);
CREATE UNIQUE INDEX report_schedule_recipients_email_key ON report_schedule_recipients (schedule_id, email_hash);

-- One run per schedule and period ("period:<from>..<to>"), or per test send
-- ("test:<uuid>"), so a restarted worker can never send a period twice.
CREATE TABLE report_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  schedule_id uuid NOT NULL REFERENCES report_schedules(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  run_key varchar(80) NOT NULL,
  is_test boolean NOT NULL DEFAULT false,
  requested_by_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  period_from date NOT NULL,
  period_to date NOT NULL CHECK (period_to >= period_from),
  status varchar(12) NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'sent', 'partly_sent', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  locked_until timestamptz(3),
  error varchar(240),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  finished_at timestamptz(3)
);
CREATE UNIQUE INDEX report_runs_key ON report_runs (schedule_id, run_key);
CREATE INDEX report_runs_queue_idx ON report_runs (status, created_at, id);
CREATE INDEX report_runs_schedule_idx ON report_runs (schedule_id, created_at DESC, id);

CREATE TABLE report_run_deliveries (
  run_id uuid NOT NULL REFERENCES report_runs(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  recipient_id uuid NOT NULL REFERENCES report_schedule_recipients(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  -- 'sending' is claimed before the email goes out, so a crash after sending
  -- can never lead to a second email (at most once per person and period).
  status varchar(8) NOT NULL CHECK (status IN ('sending', 'sent', 'skipped', 'failed')),
  reason varchar(120),
  sent_at timestamptz(3) NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, recipient_id)
);
CREATE INDEX report_run_deliveries_recipient_idx ON report_run_deliveries (recipient_id);
