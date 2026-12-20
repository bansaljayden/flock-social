-- The sensor's occupancy estimate, kept with each reading.
-- @requires column venue_sensor_data.occupancy
-- @requires column venue_sensor_data.occupancy_low
-- @requires column venue_sensor_data.occupancy_high
-- @requires column venue_sensor_data.dwell_minutes

ALTER TABLE venue_sensor_data ADD COLUMN IF NOT EXISTS occupancy INTEGER;
ALTER TABLE venue_sensor_data ADD COLUMN IF NOT EXISTS occupancy_low INTEGER;
ALTER TABLE venue_sensor_data ADD COLUMN IF NOT EXISTS occupancy_high INTEGER;
ALTER TABLE venue_sensor_data ADD COLUMN IF NOT EXISTS dwell_minutes INTEGER;
