-- When a plan was confirmed.
-- @requires column flocks.confirmed_at

ALTER TABLE flocks ADD COLUMN IF NOT EXISTS confirmed_at TIMESTAMPTZ;
