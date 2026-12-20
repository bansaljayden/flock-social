-- Crash reports people chose to send.
-- @requires table client_crash_reports

CREATE TABLE IF NOT EXISTS client_crash_reports (
  id BIGSERIAL PRIMARY KEY,
  fingerprint VARCHAR(32) NOT NULL,
  seen_on DATE NOT NULL DEFAULT CURRENT_DATE,
  boundary VARCHAR(40) NOT NULL,
  error_name VARCHAR(60) NOT NULL,
  error_message VARCHAR(200) NOT NULL DEFAULT '',
  components TEXT[] NOT NULL DEFAULT '{}',
  build VARCHAR(40),
  platform VARCHAR(10) NOT NULL,
  reports INTEGER NOT NULL DEFAULT 1,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (fingerprint, seen_on)
);

CREATE INDEX IF NOT EXISTS idx_client_crash_reports_seen ON client_crash_reports (seen_on DESC);
