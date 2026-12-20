-- When the host was told everyone had voted, so it is said once.
-- @requires column flocks.votes_in_pushed_at

ALTER TABLE flocks ADD COLUMN IF NOT EXISTS votes_in_pushed_at TIMESTAMPTZ;
