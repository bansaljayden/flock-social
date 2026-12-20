-- Whether the event lookup really ran, so an outage is not stored as a quiet night.
-- @requires column venue_owner_report_context.events_observed
-- @requires column venue_owner_report_context.events_unavailable_reason

DO $$ BEGIN
  ALTER TABLE venue_owner_report_context
    ADD COLUMN IF NOT EXISTS events_observed BOOLEAN;
EXCEPTION WHEN duplicate_column OR duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE venue_owner_report_context
    ADD COLUMN IF NOT EXISTS events_unavailable_reason TEXT;
EXCEPTION WHEN duplicate_column OR duplicate_object THEN NULL; END $$;
