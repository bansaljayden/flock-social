-- When each table was taken, left and cleared.
-- @requires table sensor_table_seatings
-- @requires column venue_profiles.tables_in_app

CREATE TABLE IF NOT EXISTS sensor_table_seatings (
  id BIGSERIAL PRIMARY KEY,
  sensor_device_id VARCHAR(100) NOT NULL REFERENCES sensor_devices(device_id) ON DELETE CASCADE,
  table_no SMALLINT NOT NULL CHECK (table_no BETWEEN 1 AND 200),
  venue_place_id VARCHAR(255) NOT NULL,
  seated_at TIMESTAMPTZ NOT NULL,
  left_at TIMESTAMPTZ,
  party_max SMALLINT NOT NULL DEFAULT 0 CHECK (party_max BETWEEN 0 AND 30),
  waited BOOLEAN NOT NULL DEFAULT false,
  cleared_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_sensor_table_seatings_venue
  ON sensor_table_seatings (venue_place_id, seated_at);

CREATE INDEX IF NOT EXISTS idx_sensor_table_seatings_unit
  ON sensor_table_seatings (sensor_device_id, table_no, left_at);

ALTER TABLE venue_profiles ADD COLUMN IF NOT EXISTS tables_in_app BOOLEAN NOT NULL DEFAULT true;
