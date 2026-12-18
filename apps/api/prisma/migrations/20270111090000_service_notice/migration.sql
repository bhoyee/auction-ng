-- Status message for buyers (owner-approved 2026-12-17): one row, a short
-- plain-text message that always has an end time.
CREATE TABLE service_notice (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  message VARCHAR(160),
  tone VARCHAR(8) NOT NULL DEFAULT 'info' CHECK (tone IN ('info', 'warning')),
  ends_at TIMESTAMPTZ(3),
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0 AND revision < 2147483647),
  updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT service_notice_message_has_end CHECK ((message IS NULL) = (ends_at IS NULL)),
  CONSTRAINT service_notice_message_length CHECK (message IS NULL OR char_length(message) BETWEEN 1 AND 160)
);
INSERT INTO service_notice (id) VALUES (1);
