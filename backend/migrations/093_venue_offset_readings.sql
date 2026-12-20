-- The readings a venue's offset is the median of.
-- @requires column ml_venue_recent_deviation.offset_readings

ALTER TABLE ml_venue_recent_deviation ADD COLUMN IF NOT EXISTS offset_readings JSONB;
