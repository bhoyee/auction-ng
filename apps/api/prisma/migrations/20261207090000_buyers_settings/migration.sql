-- Buyers settings (owner, 2026-12-02): strike reasons staff can edit in
-- Fees and rules, and saved templates for group emails.

CREATE TABLE strike_reasons (
  code varchar(24) PRIMARY KEY,
  label varchar(60) NOT NULL,
  position integer NOT NULL DEFAULT 0,
  archived_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_by_id uuid REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT strike_reasons_code_check CHECK (code ~ '^[a-z][a-z0-9_]{1,23}$')
);
CREATE UNIQUE INDEX strike_reasons_active_label_idx ON strike_reasons (lower(label))
  WHERE archived_at IS NULL;
INSERT INTO strike_reasons (code, label, position) VALUES
  ('abusive_staff', 'Abusive to staff', 1),
  ('fraud', 'Fraud suspicion', 2),
  ('other', 'Other', 99);

-- A strike's reason now comes from the editable list. Old strikes keep theirs.
ALTER TABLE strikes DROP CONSTRAINT strikes_reason_code_check;
ALTER TABLE strikes ADD CONSTRAINT strikes_reason_code_fkey
  FOREIGN KEY (reason_code) REFERENCES strike_reasons(code) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Templates for group emails sit beside the one-buyer templates.
ALTER TABLE email_templates ADD COLUMN for_groups boolean NOT NULL DEFAULT false;
DROP INDEX email_templates_active_name_idx;
CREATE UNIQUE INDEX email_templates_active_name_idx ON email_templates (for_groups, lower(name))
  WHERE archived_at IS NULL;
