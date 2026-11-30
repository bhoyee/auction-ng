-- Fraud and risk, part 2 (owner decisions 2026-11-30): a background scan runs
-- every minute over new sign-ins, bids, approved bid cancellations, refund
-- requests and invoice disputes. Each source keeps its own position so the
-- scan never misses or repeats work after a restart.
CREATE TABLE risk_scan_cursors (
  source VARCHAR(20) PRIMARY KEY CHECK (source IN ('sessions', 'bids', 'cancellations', 'refunds', 'disputes')),
  last_at TIMESTAMPTZ(3) NOT NULL,
  last_id UUID NOT NULL,
  updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- Start from now: history before this release is not re-scanned.
INSERT INTO risk_scan_cursors (source, last_at, last_id)
SELECT s, CURRENT_TIMESTAMP, '00000000-0000-0000-0000-000000000000'::uuid
FROM unnest(ARRAY['sessions', 'bids', 'cancellations', 'refunds', 'disputes']) AS s;

-- Scan positions for each source.
CREATE INDEX auth_sessions_created_scan_idx ON auth_sessions (created_at, id);
CREATE INDEX bids_created_scan_idx ON bids (created_at, id);
CREATE INDEX bid_cancellation_completed_scan_idx ON bid_cancellation_approvals (updated_at, id) WHERE status = 'completed';
CREATE INDEX refund_requests_created_scan_idx ON refund_requests (created_at, id);
CREATE INDEX invoice_disputes_created_scan_idx ON invoice_disputes (created_at, conversation_id);
