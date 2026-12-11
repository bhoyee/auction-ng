-- One buyer account per email inbox: the address without Gmail dots and "+"
-- tags, hashed. Filled for existing buyers when the API starts (the address is
-- encrypted, so SQL can't work it out). Where two existing buyers already
-- share an inbox only the older one holds it, and both keep working.
ALTER TABLE users ADD COLUMN email_inbox_hash varchar(64);
ALTER TABLE users ADD CONSTRAINT users_email_inbox_hash_format CHECK (email_inbox_hash IS NULL OR email_inbox_hash ~ '^[a-f0-9]{64}$');
CREATE UNIQUE INDEX users_email_inbox_hash_key ON users (email_inbox_hash);
