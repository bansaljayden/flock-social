-- @requires table places_photo_cache
-- @requires table places_photo_spend
-- The Places photo cache and its daily spend. Both live here because a restart used to refetch
-- every photo and reset the cap. A row is keyed by a digest of the photo name and width.
CREATE TABLE IF NOT EXISTS places_photo_cache (
  cache_key    TEXT PRIMARY KEY,
  content_type TEXT NOT NULL,
  bytes        BYTEA NOT NULL,
  byte_len     INTEGER NOT NULL,
  fetched_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- The prune deletes by age.
CREATE INDEX IF NOT EXISTS idx_places_photo_cache_fetched_at
  ON places_photo_cache(fetched_at);

-- Photo fetches per day, counted against the cap.
CREATE TABLE IF NOT EXISTS places_photo_spend (
  day        DATE PRIMARY KEY,
  fetches    INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
