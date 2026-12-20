-- How far each venue has lately run from its typical week, computed ahead so serving only reads
-- it.
CREATE TABLE IF NOT EXISTS ml_venue_recent_deviation (
  google_place_id  VARCHAR(255) PRIMARY KEY,
  -- The median, so one odd night does not move it.
  offset_pct       REAL NOT NULL,
  -- The reader sets the minimum, so a venue with one reading is still recorded.
  n_readings       INTEGER NOT NULL,
  -- The oldest reading the median covers.
  window_start     TIMESTAMPTZ,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_venue_recent_deviation_updated
  ON ml_venue_recent_deviation (updated_at);
