-- Whether a training row's event columns were measured, so a row nobody enriched is not read as a
-- night without events.
-- @requires column ml_training_data.events_observed
-- @requires column ml_training_data.events_unavailable_reason

DO $$ BEGIN
  ALTER TABLE ml_training_data
    ADD COLUMN IF NOT EXISTS events_observed BOOLEAN;
EXCEPTION WHEN duplicate_column OR duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE ml_training_data
    ADD COLUMN IF NOT EXISTS events_unavailable_reason TEXT;
EXCEPTION WHEN duplicate_column OR duplicate_object THEN NULL; END $$;
