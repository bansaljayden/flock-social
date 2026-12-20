-- A venue's newest live readings, beside its offset.
-- @requires column ml_venue_recent_deviation.recent_readings

ALTER TABLE ml_venue_recent_deviation ADD COLUMN IF NOT EXISTS recent_readings JSONB;
