-- Email service (owner decisions 2026-12-01): every email a buyer gets,
-- automatic or written by staff, is logged here with its delivery status
-- from Brevo. A hard bounce or spam complaint marks the buyer's address as
-- not reachable, and "news and offers" go only to buyers who said yes.
ALTER TABLE users
  ADD COLUMN email_status VARCHAR(12) NOT NULL DEFAULT 'ok'
    CHECK (email_status IN ('ok', 'bounced', 'complained')),
  ADD COLUMN email_status_at TIMESTAMPTZ(3),
  ADD COLUMN marketing_opt_in BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN marketing_opt_in_at TIMESTAMPTZ(3);

-- "Send me news and offers" ticked at sign-up waits on the code challenge.
ALTER TABLE auth_challenges
  ADD COLUMN pending_marketing_opt_in BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE emails (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  recipient_ciphertext BYTEA NOT NULL,
  recipient_hash VARCHAR(64) NOT NULL,
  kind VARCHAR(8) NOT NULL CHECK (kind IN ('service', 'news')),
  template_key VARCHAR(80),
  notification_id UUID UNIQUE REFERENCES notifications(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  campaign_id UUID,
  sent_by_id UUID REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  is_test BOOLEAN NOT NULL DEFAULT FALSE,
  subject_ciphertext BYTEA NOT NULL,
  content_ciphertext BYTEA NOT NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'queued' CHECK (status IN (
    'queued', 'sending', 'sent', 'delivered', 'opened', 'clicked',
    'bounced', 'complained', 'failed', 'suppressed', 'cancelled'
  )),
  suppressed_reason VARCHAR(24) CHECK (suppressed_reason IN (
    'not_reachable', 'no_news', 'suspended', 'reserved'
  )),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0 AND attempts <= 50),
  next_attempt_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  lease_until TIMESTAMPTZ(3),
  idempotency_key VARCHAR(160) NOT NULL UNIQUE,
  provider_message_id VARCHAR(255) UNIQUE,
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  sent_at TIMESTAMPTZ(3),
  delivered_at TIMESTAMPTZ(3),
  opened_at TIMESTAMPTZ(3),
  clicked_at TIMESTAMPTZ(3),
  bounced_at TIMESTAMPTZ(3),
  complained_at TIMESTAMPTZ(3),
  CHECK ((status = 'suppressed') = (suppressed_reason IS NOT NULL))
);
CREATE INDEX emails_user_idx ON emails (user_id, created_at DESC, id);
CREATE INDEX emails_campaign_idx ON emails (campaign_id, id);
CREATE INDEX emails_pending_idx ON emails (next_attempt_at, id)
  WHERE status IN ('queued', 'sending');
CREATE INDEX emails_sender_rate_idx ON emails (sent_by_id, user_id, created_at)
  WHERE sent_by_id IS NOT NULL;
