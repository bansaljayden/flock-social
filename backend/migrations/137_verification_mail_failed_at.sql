-- @requires column email_verifications.mail_failed_at
-- When a confirmation email is known not to have left.

ALTER TABLE email_verifications ADD COLUMN IF NOT EXISTS mail_failed_at TIMESTAMPTZ;
