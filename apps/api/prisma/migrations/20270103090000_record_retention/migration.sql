-- Deleted items are removed permanently after 30 or 60 days unless restored
-- (owner 2026-12-12). One row; admins with records.purge choose the days.
CREATE TABLE record_retention (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  purge_after_days SMALLINT NOT NULL DEFAULT 30
    CONSTRAINT record_retention_days CHECK (purge_after_days IN (30, 60)),
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  updated_by_id UUID REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
INSERT INTO record_retention (id) VALUES (1);
CREATE INDEX record_retention_updated_by_idx ON record_retention (updated_by_id);
