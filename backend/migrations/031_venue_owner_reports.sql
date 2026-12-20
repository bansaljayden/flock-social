-- The venue owner's own reading of how full the place is, 0 to 100.

CREATE TABLE IF NOT EXISTS venue_owner_reports (
  id SERIAL PRIMARY KEY,
  venue_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  google_place_id VARCHAR(255) NOT NULL,
  busy_percent SMALLINT NOT NULL CHECK (busy_percent BETWEEN 0 AND 100),
  retracted BOOLEAN NOT NULL DEFAULT false,
  diverged BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Serving reads the newest live row per place.
CREATE INDEX IF NOT EXISTS idx_venue_owner_reports_place_created
  ON venue_owner_reports (google_place_id, created_at DESC)
  WHERE retracted = false;

-- The rate limit reads an owner's reports today, and the export sweeps by venue.
CREATE INDEX IF NOT EXISTS idx_venue_owner_reports_user_created
  ON venue_owner_reports (venue_user_id, created_at DESC);
