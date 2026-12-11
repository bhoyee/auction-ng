-- Insights › Reports part 2 (2026-12-10): read models for the Buyers and
-- Operations reports, refreshed by the analytics job with the others.

-- One row per buyer per Lagos day they bid or won.
CREATE MATERIALIZED VIEW report_buyer_daily AS
WITH bids AS (
  SELECT (a.created_at AT TIME ZONE 'Africa/Lagos')::date AS day, bi.user_id,
    count(*)::bigint AS bids
  FROM bid_acceptances a JOIN bid_funding_intents bi ON bi.id = a.id
  GROUP BY 1, 2
), wins AS (
  SELECT (s.end_at AT TIME ZONE 'Africa/Lagos')::date AS day, s.winner_id AS user_id,
    count(*)::bigint AS won, sum(s.hammer_kobo)::bigint AS spend
  FROM lot_settlements s
  WHERE s.winner_id IS NOT NULL
  GROUP BY 1, 2
)
SELECT COALESCE(b.day, w.day) AS day, COALESCE(b.user_id, w.user_id) AS user_id,
  COALESCE(b.bids, 0)::bigint AS bids, COALESCE(w.won, 0)::bigint AS won,
  COALESCE(w.spend, 0)::bigint AS spend
FROM bids b FULL JOIN wins w ON w.day = b.day AND w.user_id = b.user_id;
CREATE UNIQUE INDEX report_buyer_daily_key_idx ON report_buyer_daily (day, user_id);
CREATE INDEX report_buyer_daily_user_idx ON report_buyer_daily (user_id, day);

-- Lots added per Lagos day, by the staff member, location and category.
CREATE MATERIALIZED VIEW report_intake_daily AS
SELECT (l.created_at AT TIME ZONE 'Africa/Lagos')::date AS day,
  l.location_id, l.category_id,
  COALESCE(l.created_by_id, '00000000-0000-0000-0000-000000000000'::uuid) AS staff_id,
  count(*)::bigint AS lots
FROM lots l
GROUP BY 1, 2, 3, 4;
CREATE UNIQUE INDEX report_intake_daily_key_idx
  ON report_intake_daily (day, location_id, category_id, staff_id);

-- Period lookups for the Support and Operations reports.
CREATE INDEX support_conversations_created_idx ON support_conversations (created_at);
CREATE INDEX pickup_storage_cases_review_idx ON pickup_storage_cases (review_at);
CREATE INDEX pickup_storage_cases_collected_idx ON pickup_storage_cases (collected_at)
  WHERE collected_at IS NOT NULL;
