-- The weather in each city through a night, kept so a question about a past night can still be
-- answered.

CREATE TABLE IF NOT EXISTS night_context (
  id BIGSERIAL PRIMARY KEY,
  city VARCHAR(100) NOT NULL,
  night DATE NOT NULL,
  hour SMALLINT NOT NULL CHECK (hour BETWEEN 0 AND 23),
  temp NUMERIC(5,1),
  feels_like NUMERIC(5,1),
  humidity SMALLINT,
  wind_speed NUMERIC(5,1),
  conditions VARCHAR(100),
  condition_code INTEGER,
  is_raining BOOLEAN,
  observed_at TIMESTAMPTZ NOT NULL,
  source VARCHAR(32) NOT NULL DEFAULT 'openweathermap',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (city, night, hour)
);

CREATE INDEX IF NOT EXISTS idx_night_context_night ON night_context(night);

CREATE TABLE IF NOT EXISTS night_context_runs (
  city VARCHAR(100) NOT NULL,
  night DATE NOT NULL,
  kind VARCHAR(16) NOT NULL,
  ran_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ok BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (city, night, kind)
);
