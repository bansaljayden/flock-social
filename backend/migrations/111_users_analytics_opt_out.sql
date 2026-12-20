-- Whether an account has turned usage analytics off.
-- @requires column users.analytics_opt_out

ALTER TABLE users ADD COLUMN IF NOT EXISTS analytics_opt_out BOOLEAN NOT NULL DEFAULT FALSE;
