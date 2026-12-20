-- A corrected bill keeps the figure it replaced.
-- @requires column cost_reconciled.previous_usd_per_month
-- @requires column cost_reconciled.previous_as_of
ALTER TABLE cost_reconciled ADD COLUMN IF NOT EXISTS previous_usd_per_month NUMERIC(10, 2);
ALTER TABLE cost_reconciled ADD COLUMN IF NOT EXISTS previous_as_of DATE;
