-- Game nights for the crowd model.
CREATE TABLE IF NOT EXISTS ml_sports_events (
  id BIGSERIAL PRIMARY KEY,
  sportsdb_event_id VARCHAR(32) NOT NULL UNIQUE,
  league VARCHAR(16) NOT NULL,
  season VARCHAR(16) NOT NULL,
  team_key VARCHAR(32) NOT NULL,
  is_home BOOLEAN NOT NULL,
  opponent VARCHAR(128),
  event_utc TIMESTAMPTZ,
  event_local_date DATE,
  event_local_time TIME,
  venue_name VARCHAR(255),
  venue_lat DOUBLE PRECISION,
  venue_lon DOUBLE PRECISION,
  raw_status VARCHAR(64),
  collected_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Which tracked teams play on one date.
CREATE INDEX IF NOT EXISTS idx_ml_sports_events_date ON ml_sports_events (event_local_date);
CREATE INDEX IF NOT EXISTS idx_ml_sports_events_team_date ON ml_sports_events (team_key, event_local_date);
