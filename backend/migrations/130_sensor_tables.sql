-- Which tables are free, taken, waiting or to be cleared, as the table camera last saw them.
-- @requires column venue_sensor_data.tables_total
-- @requires column venue_sensor_data.tables_occupied
-- @requires column venue_sensor_data.tables_waiting
-- @requires column venue_sensor_data.tables_to_clear
-- @requires table sensor_table_states
-- @requires column sensor_table_states.seats

ALTER TABLE venue_sensor_data ADD COLUMN IF NOT EXISTS tables_total INTEGER;
ALTER TABLE venue_sensor_data ADD COLUMN IF NOT EXISTS tables_occupied INTEGER;
ALTER TABLE venue_sensor_data ADD COLUMN IF NOT EXISTS tables_waiting INTEGER;
ALTER TABLE venue_sensor_data ADD COLUMN IF NOT EXISTS tables_to_clear INTEGER;

CREATE TABLE IF NOT EXISTS sensor_table_states (
  sensor_device_id VARCHAR(100) NOT NULL REFERENCES sensor_devices(device_id) ON DELETE CASCADE,
  table_no SMALLINT NOT NULL CHECK (table_no BETWEEN 1 AND 200),
  venue_place_id VARCHAR(255) NOT NULL,
  people SMALLINT NOT NULL CHECK (people BETWEEN 0 AND 30),
  state CHAR(1) NOT NULL CHECK (state IN ('f', 's', 'w', 'c')),
  state_since TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (sensor_device_id, table_no)
);

ALTER TABLE sensor_table_states ADD COLUMN IF NOT EXISTS seats SMALLINT CHECK (seats BETWEEN 1 AND 30);

-- Read by place.
CREATE INDEX IF NOT EXISTS idx_sensor_table_states_venue ON sensor_table_states (venue_place_id);
