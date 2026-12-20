-- @noTransaction
-- Indexes for five sequential scans on busy reads, built without a write lock (008 explains the
-- cleanup).
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_index i ON i.indexrelid = c.oid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE NOT i.indisvalid
      AND n.nspname = 'public'
      AND c.relname = ANY (ARRAY[
        'idx_venue_owner_reports_diverged',
        'idx_emergency_alerts_user_created',
        'idx_venue_sensor_data_device_recorded',
        'idx_venue_reviews_place_created',
        'idx_venue_reviews_user',
        'idx_emoji_reactions_user'
      ])
  LOOP
    EXECUTE format('DROP INDEX IF EXISTS public.%I', r.relname);
  END LOOP;
END $$;

-- Every crowd read counts a place's diverged owner reports, retracted ones included, which the
-- partial index in 031 does not cover.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_venue_owner_reports_diverged
  ON venue_owner_reports (google_place_id, created_at DESC)
  WHERE diverged = true;

-- The SOS cooldown and account deletion read alerts by person.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_emergency_alerts_user_created
  ON emergency_alerts (user_id, created_at DESC);

-- A repeated sensor reading is found by device and time.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_venue_sensor_data_device_recorded
  ON venue_sensor_data (sensor_device_id, recorded_at);

-- A place's reviews, newest first.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_venue_reviews_place_created
  ON venue_reviews (google_place_id, created_at DESC);

-- Account deletion walks both tables by person.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_venue_reviews_user
  ON venue_reviews (user_id, created_at);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_emoji_reactions_user
  ON emoji_reactions (user_id);
