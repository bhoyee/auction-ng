-- Buyer page (owner decisions 2026-12-01): staff notes with @mentions, a log
-- of every phone number reveal, a strike reason from a fixed list and an
-- optional end date on a suspension.

-- A suspension can end by itself on a chosen date. Rule-based and
-- three-strike suspensions have no end date.
ALTER TABLE users ADD COLUMN suspended_until timestamptz(3);
CREATE INDEX users_suspended_until_idx ON users (suspended_until)
  WHERE suspended_until IS NOT NULL;

-- Why a strike was given: "Abusive to staff", "Fraud suspicion" or "Other".
-- Older strikes (and strikes from Fraud and risk without a reason) stay NULL.
ALTER TABLE strikes ADD COLUMN reason_code varchar(24);
ALTER TABLE strikes ADD CONSTRAINT strikes_reason_code_check
  CHECK (reason_code IS NULL OR reason_code IN ('abusive_staff', 'fraud', 'other'));

-- Notes staff keep about a buyer. The text is encrypted; mentions are the
-- staff members told about the note in their bell.
CREATE TABLE buyer_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  author_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  body_ciphertext bytea NOT NULL,
  mentions uuid[] NOT NULL DEFAULT '{}',
  idempotency_key uuid NOT NULL UNIQUE,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  CONSTRAINT buyer_notes_mentions_check CHECK (cardinality(mentions) <= 10)
);
CREATE INDEX buyer_notes_user_idx ON buyer_notes (user_id, created_at DESC, id DESC);
CREATE INDEX buyer_notes_author_idx ON buyer_notes (author_id);

-- Every time a staff member sees a buyer's full phone number.
CREATE TABLE phone_reveals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  staff_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX phone_reveals_user_idx ON phone_reveals (user_id, created_at DESC, id DESC);
CREATE INDEX phone_reveals_staff_idx ON phone_reveals (staff_id, created_at);
