-- Each look the table camera took and what came of it. No picture is stored.
-- @requires table sensor_camera_looks

CREATE TABLE IF NOT EXISTS sensor_camera_looks (
  id BIGSERIAL PRIMARY KEY,
  sensor_device_id VARCHAR(100) NOT NULL REFERENCES sensor_devices(device_id) ON DELETE CASCADE,
  venue_place_id VARCHAR(255) NOT NULL,
  at TIMESTAMPTZ,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  look VARCHAR(5) NOT NULL CHECK (look IN ('room', 'table')),
  table_no SMALLINT CHECK (table_no BETWEEN 1 AND 200),
  result VARCHAR(6) NOT NULL CHECK (result IN ('found', 'clear', 'dishes', 'person', 'failed')),
  found SMALLINT CHECK (found BETWEEN 0 AND 200),
  CHECK ((look = 'room' AND table_no IS NULL) OR (look = 'table' AND table_no IS NOT NULL)),
  CHECK (found IS NULL OR look = 'room')
);

CREATE INDEX IF NOT EXISTS idx_sensor_camera_looks_venue
  ON sensor_camera_looks (venue_place_id, (COALESCE(at, received_at)));

CREATE INDEX IF NOT EXISTS idx_sensor_camera_looks_unit
  ON sensor_camera_looks (sensor_device_id, received_at);
