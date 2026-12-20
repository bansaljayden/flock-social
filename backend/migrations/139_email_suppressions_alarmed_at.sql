-- @requires column email_suppressions.alarmed_at
-- When the admins were told about a locked-out address, so it is said once.

ALTER TABLE email_suppressions ADD COLUMN IF NOT EXISTS alarmed_at TIMESTAMPTZ;
