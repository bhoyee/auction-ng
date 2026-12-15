-- Engineering › Database backups (2026-12-15): a daily staff alert when the
-- database backup, its off-site copy or the weekly test restore has a problem.
ALTER TABLE staff_activity_events DROP CONSTRAINT staff_activity_events_kind_check;
ALTER TABLE staff_activity_events ADD CONSTRAINT staff_activity_events_kind_check
  CHECK (kind IN ('withdrawal.review', 'bid-cancellation.review', 'support.open',
    'support.reply', 'sale.completed', 'workspace.changed',
    'bidding.paused', 'bidding.resumed', 'risk.flag', 'email-group.review',
    'system.disk', 'expense.review', 'reconciliation.exceptions', 'ledger.integrity',
    'refund.review', 'withdrawal.failed', 'payouts.low_balance',
    'reconciliation.failed', 'reconciliation.weekly', 'support.sla',
    'system.backup'));
