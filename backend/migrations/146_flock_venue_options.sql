-- @requires table flock_venue_options
-- @requires column flock_venue_options.added_by
-- The places put up for a plan's vote, kept after the vote of whoever put one up moves on.
-- They go with the account, as its votes do.

CREATE TABLE IF NOT EXISTS flock_venue_options (
  id SERIAL PRIMARY KEY,
  flock_id INTEGER NOT NULL REFERENCES flocks(id) ON DELETE CASCADE,
  venue_name VARCHAR(255) NOT NULL,
  venue_id VARCHAR(255),
  added_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (flock_id, venue_name)
);

CREATE INDEX IF NOT EXISTS idx_flock_venue_options_added_by
  ON flock_venue_options (added_by);

-- A place voted for on a plan still being made was put up by the first member to vote for it.
INSERT INTO flock_venue_options (flock_id, venue_name, venue_id, added_by, created_at)
SELECT DISTINCT ON (vv.flock_id, vv.venue_name)
       vv.flock_id, vv.venue_name, vv.venue_id, vv.user_id,
       COALESCE(vv.created_at AT TIME ZONE 'UTC', NOW())
  FROM venue_votes vv
  JOIN flocks f ON f.id = vv.flock_id AND f.status = 'planning'
  JOIN users u ON u.id = vv.user_id AND u.is_banned IS NOT TRUE
  JOIN flock_members fm ON fm.flock_id = vv.flock_id AND fm.user_id = vv.user_id
   AND fm.status = 'accepted'
 ORDER BY vv.flock_id, vv.venue_name, vv.created_at, vv.id
ON CONFLICT (flock_id, venue_name) DO NOTHING;
