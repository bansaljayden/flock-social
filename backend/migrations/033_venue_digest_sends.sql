-- One row per weekly digest sent, so a restart never mails a venue twice.
CREATE TABLE IF NOT EXISTS venue_digest_sends (
  venue_profile_id INTEGER NOT NULL REFERENCES venue_profiles(id) ON DELETE CASCADE,
  week_start DATE NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (venue_profile_id, week_start)
);

-- For the prune of markers older than 90 days.
CREATE INDEX IF NOT EXISTS idx_venue_digest_sends_sent_at ON venue_digest_sends(sent_at);
