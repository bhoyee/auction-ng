-- Disputes end to end (2026-12-07): ticket history records refund decisions
-- raised from a ticket and disputes opened by the assistant's refund flow.
ALTER TABLE support_ticket_events DROP CONSTRAINT support_ticket_events_type_check;
ALTER TABLE support_ticket_events ADD CONSTRAINT support_ticket_events_type_check
  CHECK (type IN ('created', 'state', 'assigned', 'transferred', 'priority', 'category',
    'tags', 'snoozed', 'sla_breached', 'first_reply', 'reopened', 'closed', 'assistant', 'rated',
    'retention_files', 'retention_done', 'refund', 'dispute'));
