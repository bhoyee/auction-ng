-- Account lockout for buyers and staff (2026-12-16): longer locks for repeats.
ALTER TABLE staff_credentials
  ADD COLUMN lock_level integer NOT NULL DEFAULT 0,
  ADD COLUMN last_failed_at timestamptz(3),
  ADD CONSTRAINT staff_credentials_lock_level_range CHECK (lock_level BETWEEN 0 AND 3);

-- Keyed by the hashed email, not the account, so an address without an account
-- is answered exactly like one with an account.
CREATE TABLE buyer_sign_in_guards (
  email_hash varchar(64) NOT NULL,
  device_hash varchar(64) NOT NULL DEFAULT '',
  failed_attempts integer NOT NULL DEFAULT 0,
  lock_level integer NOT NULL DEFAULT 0,
  locked_until timestamptz(3),
  last_failed_at timestamptz(3) NOT NULL,
  CONSTRAINT buyer_sign_in_guards_pkey PRIMARY KEY (email_hash, device_hash),
  CONSTRAINT buyer_sign_in_guards_failed_attempts_range CHECK (failed_attempts BETWEEN 0 AND 5),
  CONSTRAINT buyer_sign_in_guards_lock_level_range CHECK (lock_level BETWEEN 0 AND 3)
);
CREATE INDEX buyer_sign_in_guards_last_failed_at_idx ON buyer_sign_in_guards (last_failed_at);

-- "Has this buyer signed in on this device?" runs on every sign-in.
CREATE INDEX auth_sessions_user_id_device_hash_created_at_idx ON auth_sessions (user_id, device_hash, created_at);
