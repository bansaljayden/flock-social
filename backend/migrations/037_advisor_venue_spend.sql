-- The advisor's daily meters per venue, kept across restarts.

CREATE TABLE IF NOT EXISTS advisor_venue_spend (
  day           date   NOT NULL,
  venue_user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  answers       integer NOT NULL DEFAULT 0,
  tokens        bigint  NOT NULL DEFAULT 0,
  PRIMARY KEY (day, venue_user_id)
);

-- Yesterday's rows are never read again, so they are swept.
CREATE INDEX IF NOT EXISTS idx_advisor_venue_spend_day
  ON advisor_venue_spend (day);
