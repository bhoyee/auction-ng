-- Session risk (2026-12-16): where each sign-in was last seen, and what was
-- unusual about it while it was in use.
CREATE TABLE session_risk_states (
  family_id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  country varchar(2),
  country_at timestamptz(3),
  device_label varchar(80),
  settled_at timestamptz(3),
  settled_country varchar(2),
  settled_device varchar(80),
  created_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX session_risk_states_user_idx ON session_risk_states (user_id, country_at DESC);

CREATE TABLE session_risk_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  audience varchar(8) NOT NULL,
  kind varchar(24) NOT NULL,
  points integer NOT NULL,
  score integer NOT NULL,
  outcome varchar(8) NOT NULL,
  enforced boolean NOT NULL,
  detail varchar(120) NOT NULL DEFAULT '',
  place varchar(80) NOT NULL DEFAULT '',
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  CONSTRAINT session_risk_events_audience CHECK (audience IN ('staff', 'buyer')),
  CONSTRAINT session_risk_events_kind CHECK (kind IN ('impossible-travel',
    'browser-changed', 'refused-pages', 'many-exports', 'many-profiles',
    'failed-confirmation', 'risky-withdrawal')),
  CONSTRAINT session_risk_events_points CHECK (points >= 0 AND score >= points),
  CONSTRAINT session_risk_events_outcome CHECK (outcome IN ('none', 'confirm', 'end', 'review'))
);
CREATE INDEX session_risk_events_family_idx ON session_risk_events (family_id, created_at DESC);
CREATE INDEX session_risk_events_user_idx ON session_risk_events (user_id, created_at DESC, id);
CREATE INDEX session_risk_events_recent_idx ON session_risk_events (created_at DESC, id);

ALTER TABLE staff_activity_events DROP CONSTRAINT staff_activity_events_kind_check;
ALTER TABLE staff_activity_events ADD CONSTRAINT staff_activity_events_kind_check
  CHECK (kind IN ('withdrawal.review', 'bid-cancellation.review', 'support.open',
    'support.reply', 'sale.completed', 'workspace.changed',
    'bidding.paused', 'bidding.resumed', 'risk.flag', 'email-group.review',
    'system.disk', 'expense.review', 'reconciliation.exceptions', 'ledger.integrity',
    'refund.review', 'withdrawal.failed', 'payouts.low_balance',
    'reconciliation.failed', 'reconciliation.weekly', 'support.sla',
    'system.backup', 'security.session'));
