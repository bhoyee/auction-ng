-- Support part 3a (2026-12-06): the guided assistant, help articles staff
-- can edit, buyer ratings and bundled reply emails.

-- Help articles: one question and its answer, grouped by help topic. The
-- body uses the same blocks as the website's help centre (text, steps, list,
-- table). Search uses a generated tsvector over title, summary, keywords and
-- the body's text.
CREATE TABLE help_articles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug varchar(80) NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  topic varchar(24) NOT NULL,
  title varchar(120) NOT NULL CHECK (length(btrim(title)) >= 3),
  summary varchar(240) NOT NULL DEFAULT '',
  body jsonb NOT NULL CHECK (jsonb_typeof(body) = 'array' AND jsonb_array_length(body) BETWEEN 1 AND 30),
  keywords varchar(240) NOT NULL DEFAULT '',
  sort int NOT NULL DEFAULT 0,
  published boolean NOT NULL DEFAULT false,
  version int NOT NULL DEFAULT 0,
  created_by_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  updated_by_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  archived_at timestamptz(3),
  search tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('english', title), 'A') ||
    setweight(to_tsvector('english', keywords), 'A') ||
    setweight(to_tsvector('english', summary), 'B') ||
    setweight(jsonb_to_tsvector('english', body, '["string"]'), 'C')
  ) STORED
);
CREATE INDEX help_articles_search_idx ON help_articles USING gin (search);
CREATE INDEX help_articles_list_idx ON help_articles (topic, sort, id) WHERE archived_at IS NULL;

-- Assistant flows: on/off and the words buyers see. Defaults live in code;
-- a row holds only what staff changed.
CREATE TABLE support_assistant_flows (
  key varchar(16) PRIMARY KEY CHECK (key IN ('greeting', 'topup', 'pickup', 'refund', 'bidding', 'account', 'articles')),
  enabled boolean NOT NULL DEFAULT true,
  copy jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(copy) = 'object'),
  version int NOT NULL DEFAULT 0,
  updated_by_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  updated_at timestamptz(3) NOT NULL DEFAULT now()
);
INSERT INTO support_assistant_flows (key)
VALUES ('greeting'), ('topup'), ('pickup'), ('refund'), ('bidding'), ('account'), ('articles');

-- Quick-reply buttons under an assistant message ({id, label}, at most 8).
ALTER TABLE support_messages
  ADD COLUMN actions jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD CONSTRAINT support_messages_actions_shape
    CHECK (jsonb_typeof(actions) = 'array' AND jsonb_array_length(actions) <= 8
      AND (jsonb_array_length(actions) = 0 OR kind = 'assistant'));

-- Where the buyer is in an assistant flow, and when we last emailed them
-- about this ticket (at most one email per ten minutes).
ALTER TABLE support_conversations
  ADD COLUMN assistant_state jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(assistant_state) = 'object'),
  ADD COLUMN notified_at timestamptz(3);

-- New history entries: assistant flow outcomes and buyer ratings.
ALTER TABLE support_ticket_events DROP CONSTRAINT support_ticket_events_type_check;
ALTER TABLE support_ticket_events ADD CONSTRAINT support_ticket_events_type_check
  CHECK (type IN ('created', 'state', 'assigned', 'transferred', 'priority', 'category',
    'tags', 'snoozed', 'sla_breached', 'first_reply', 'reopened', 'closed', 'assistant', 'rated'));
