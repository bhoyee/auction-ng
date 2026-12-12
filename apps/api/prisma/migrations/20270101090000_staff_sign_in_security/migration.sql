-- Staff sign-in security (2026-12-12): lock an account for 15 minutes after
-- five wrong passwords or codes in a row, remember each sign-in's device so
-- staff can see and end them, and let staff reset a forgotten password by
-- email. Addresses are stored masked (102.89.x.x); no location lookup.
ALTER TABLE staff_credentials
  ADD COLUMN failed_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN locked_until timestamptz(3),
  ADD COLUMN password_changed_at timestamptz(3);
ALTER TABLE staff_credentials ADD CONSTRAINT staff_credentials_failed_attempts_range CHECK (failed_attempts BETWEEN 0 AND 5);

-- One row per sign-in (a session family): token renewals keep the same row.
CREATE TABLE staff_sign_ins (
  family_id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  device_hash varchar(64) NOT NULL,
  device_label varchar(80) NOT NULL,
  ip_masked varchar(48) NOT NULL,
  method varchar(16) NOT NULL,
  new_device boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  CONSTRAINT staff_sign_ins_method CHECK (method IN ('password', 'password_totp', 'recovery')),
  CONSTRAINT staff_sign_ins_device_hash_format CHECK (device_hash ~ '^[a-f0-9]{64}$')
);
CREATE INDEX staff_sign_ins_user_idx ON staff_sign_ins (user_id, created_at DESC, family_id);
CREATE INDEX staff_sign_ins_device_idx ON staff_sign_ins (user_id, device_hash, created_at);

-- Single-use, 30-minute password reset links. Only the token's hash is kept.
CREATE TABLE staff_password_resets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  token_hash varchar(64) NOT NULL UNIQUE,
  requested_by_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  expires_at timestamptz(3) NOT NULL,
  used_at timestamptz(3),
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  CONSTRAINT staff_password_resets_attempts_range CHECK (attempts BETWEEN 0 AND 5)
);
CREATE INDEX staff_password_resets_user_idx ON staff_password_resets (user_id, expires_at, id);
