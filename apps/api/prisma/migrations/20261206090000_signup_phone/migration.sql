-- Sign-up asks for a Nigerian mobile number (owner, 2026-12-02). It waits
-- (encrypted) on the email-code challenge until the account is created.
ALTER TABLE auth_challenges ADD COLUMN pending_phone_ciphertext bytea;
ALTER TABLE auth_challenges ADD COLUMN pending_phone_hash varchar(64);
