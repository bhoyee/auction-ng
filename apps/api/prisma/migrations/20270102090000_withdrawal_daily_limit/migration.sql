-- Daily withdrawal limit per buyer moves from an environment variable to
-- Fees and rules (owner 2026-12-12). Starts at the old default, ₦500,000.
ALTER TABLE payout_rules
  ADD COLUMN daily_limit_kobo BIGINT NOT NULL DEFAULT 50000000,
  ADD CONSTRAINT payout_rules_daily_limit_range
    CHECK (daily_limit_kobo BETWEEN 100000 AND 10000000000);
