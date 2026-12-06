-- Support part 2a (2026-12-06): "seen" markers for both sides and the
-- per-agent tab-count setting. Typing and presence are never stored.
ALTER TABLE support_conversations
  ADD COLUMN buyer_seen_sequence integer CHECK (buyer_seen_sequence >= 0),
  ADD COLUMN buyer_seen_at timestamptz(3),
  ADD COLUMN staff_seen_sequence integer CHECK (staff_seen_sequence >= 0),
  ADD COLUMN staff_seen_at timestamptz(3),
  ADD CONSTRAINT support_conversations_buyer_seen_pair
    CHECK ((buyer_seen_sequence IS NULL) = (buyer_seen_at IS NULL)),
  ADD CONSTRAINT support_conversations_staff_seen_pair
    CHECK ((staff_seen_sequence IS NULL) = (staff_seen_at IS NULL));

ALTER TABLE support_agents
  ADD COLUMN title_count boolean NOT NULL DEFAULT true;
