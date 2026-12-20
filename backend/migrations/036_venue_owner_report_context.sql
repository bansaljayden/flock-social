-- What the world looked like when an owner moved the slider.

CREATE TABLE IF NOT EXISTS venue_owner_report_context (
  report_id INTEGER PRIMARY KEY REFERENCES venue_owner_reports(id) ON DELETE CASCADE,

  -- Weather at the venue, or NULL when the lookup failed.
  temperature NUMERIC(5,1),
  feels_like NUMERIC(5,1),
  humidity SMALLINT,
  wind_speed NUMERIC(5,1),
  weather_condition VARCHAR(100),
  weather_condition_code INTEGER,
  is_raining BOOLEAN,

  -- Events nearby at that moment, by the same window training uses.
  has_nearby_event BOOLEAN,
  total_nearby_events INTEGER,
  total_nearby_attendance INTEGER,
  nearest_event_distance_km NUMERIC(6,2),
  nearest_event_attendance INTEGER,
  nearest_event_type VARCHAR(100),

  -- The newest score Flock had published for the venue just before.
  served_prediction_id BIGINT,
  served_score SMALLINT CHECK (served_score BETWEEN 0 AND 100),
  served_prediction_method TEXT,
  served_model_version TEXT,
  served_at TIMESTAMPTZ,

  -- The venue's own clock and identity at that moment.
  day_of_week SMALLINT CHECK (day_of_week BETWEEN 0 AND 6),
  hour SMALLINT CHECK (hour BETWEEN 0 AND 23),
  timezone VARCHAR(50),
  venue_category VARCHAR(100),

  captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- The newest published score for one venue.
CREATE INDEX IF NOT EXISTS idx_served_predictions_venue_at
  ON served_predictions (venue_place_id, served_at DESC);
