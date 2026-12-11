-- Insights › Reports part 3 (2026-12-11): background exports. A job is
-- queued by staff, rendered by the worker and kept for 7 days.
CREATE TABLE report_export_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requested_by_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  idempotency_key uuid NOT NULL,
  kind varchar(12) NOT NULL CHECK (kind IN ('report', 'custom')),
  format varchar(8) NOT NULL CHECK (format IN ('xlsx', 'csv', 'pdf')),
  title varchar(160) NOT NULL,
  spec jsonb NOT NULL,
  status varchar(12) NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'ready', 'failed', 'expired')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  locked_until timestamptz(3),
  row_count integer CHECK (row_count >= 0),
  byte_size integer CHECK (byte_size >= 0),
  truncated boolean NOT NULL DEFAULT false,
  file_key varchar(200),
  file_name varchar(160),
  error varchar(240),
  expires_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  finished_at timestamptz(3),
  CONSTRAINT report_export_jobs_ready_file CHECK (
    status <> 'ready' OR (file_key IS NOT NULL AND file_name IS NOT NULL AND expires_at IS NOT NULL)
  )
);
CREATE UNIQUE INDEX report_export_jobs_request_key ON report_export_jobs (requested_by_id, idempotency_key);
CREATE INDEX report_export_jobs_queue_idx ON report_export_jobs (status, created_at, id);
CREATE INDEX report_export_jobs_owner_idx ON report_export_jobs (requested_by_id, created_at DESC, id);
CREATE INDEX report_export_jobs_expiry_idx ON report_export_jobs (expires_at);
