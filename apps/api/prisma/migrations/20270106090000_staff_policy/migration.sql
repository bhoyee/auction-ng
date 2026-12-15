-- Staff access policy (2026-12-15): two-step sign-in after seven days, a
-- confirmation per sign-in for sensitive actions, and where each audited
-- action came from.
ALTER TABLE staff_credentials ADD COLUMN two_step_due_at timestamptz(3);
-- Staff who already use the portal get seven days from this release. Anyone
-- else starts their seven days at their first sign-in.
UPDATE staff_credentials c
  SET two_step_due_at = now() + interval '7 days'
  FROM users u
  WHERE u.id = c.user_id AND NOT u.authenticator_enabled
    AND EXISTS (SELECT 1 FROM staff_sign_ins s WHERE s.user_id = c.user_id);

ALTER TABLE staff_sign_ins
  ADD COLUMN countries varchar(2)[] NOT NULL DEFAULT '{}',
  ADD COLUMN attention varchar(16)[] NOT NULL DEFAULT '{}',
  ADD COLUMN confirmed_until timestamptz(3);

ALTER TABLE audit_log
  ADD COLUMN ip_masked varchar(48),
  ADD COLUMN country varchar(2),
  ADD COLUMN session_id uuid;

ALTER TABLE account_security_challenges DROP CONSTRAINT account_security_challenges_purpose_check;
ALTER TABLE account_security_challenges ADD CONSTRAINT account_security_challenges_purpose_check
  CHECK (purpose IN ('enable','disable','rotate','recovery','change-password','purchase-unlock','staff-confirm'));
