-- Support part 4: chats are cleared 2 years after they close. A cleared
-- ticket keeps its number, dates, category, priority and stars for the
-- support figures, but no content and no link to the buyer.
ALTER TABLE support_conversations
  ALTER COLUMN buyer_id DROP NOT NULL,
  ALTER COLUMN created_by_id DROP NOT NULL,
  ADD COLUMN anonymised_at timestamptz(3);

-- A ticket that still has content always has a buyer and a creator.
ALTER TABLE support_conversations
  ADD CONSTRAINT support_conversations_owner_check
  CHECK (anonymised_at IS NOT NULL OR (buyer_id IS NOT NULL AND created_by_id IS NOT NULL));

-- Closed tickets still waiting to be cleared, oldest first.
CREATE INDEX support_conversations_retention_idx
  ON support_conversations (closed_at, id)
  WHERE anonymised_at IS NULL AND closed_at IS NOT NULL;

-- Private files of a cleared ticket waiting to be deleted, then done.
ALTER TABLE support_ticket_events DROP CONSTRAINT support_ticket_events_type_check;
ALTER TABLE support_ticket_events ADD CONSTRAINT support_ticket_events_type_check
  CHECK (type IN ('created', 'state', 'assigned', 'transferred', 'priority', 'category',
    'tags', 'snoozed', 'sla_breached', 'first_reply', 'reopened', 'closed', 'assistant', 'rated',
    'retention_files', 'retention_done'));
