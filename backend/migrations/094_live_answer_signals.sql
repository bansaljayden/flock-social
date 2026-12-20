-- What BestTime's live answer says about itself, kept with each reading.
-- @requires column ml_training_data.live_hour_start
-- @requires column ml_training_data.live_venue_open
-- @requires column ml_training_data.live_local_time

ALTER TABLE ml_training_data ADD COLUMN IF NOT EXISTS live_hour_start SMALLINT;
ALTER TABLE ml_training_data ADD COLUMN IF NOT EXISTS live_venue_open BOOLEAN;
ALTER TABLE ml_training_data ADD COLUMN IF NOT EXISTS live_local_time VARCHAR(48);
