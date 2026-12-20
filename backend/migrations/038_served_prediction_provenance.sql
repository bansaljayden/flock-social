-- Which screen a published score came from, and the clock it was scored on.

-- Only a duplicate is ignored here, so a lock timeout fails the migration instead of passing for
-- success.
-- @requires column served_predictions.source
-- @requires column served_predictions.local_day
-- @requires column served_predictions.local_hour

DO $$ BEGIN
  ALTER TABLE served_predictions ADD COLUMN IF NOT EXISTS source VARCHAR(24)
    CHECK (source IN ('detail', 'detail_client_clock', 'batch'));
EXCEPTION WHEN duplicate_column OR duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE served_predictions ADD COLUMN IF NOT EXISTS local_day SMALLINT
    CHECK (local_day BETWEEN 0 AND 6);
EXCEPTION WHEN duplicate_column OR duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE served_predictions ADD COLUMN IF NOT EXISTS local_hour SMALLINT
    CHECK (local_hour BETWEEN 0 AND 23);
EXCEPTION WHEN duplicate_column OR duplicate_object THEN NULL; END $$;
