-- @noTransaction
-- Composite indexes for the tables that grow fastest, built without a write lock. A build that
-- died partway leaves an invalid index that IF NOT EXISTS would skip for good, so any of those are
-- dropped first.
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
        'idx_messages_flock_created',
        'idx_dm_sender_receiver_created',
        'idx_dm_receiver_sender_created',
        'idx_dm_reply_to',
        'idx_venue_checkins_place_created',
        'idx_venue_votes_user',
        'idx_ml_venues_lat_lng',
        'idx_venue_sensor_data_place_recorded'
      ])
  LOOP
    EXECUTE format('DROP INDEX IF EXISTS public.%I', r.relname);
  END LOOP;
END $$;

-- A plan's chat, newest first.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_messages_flock_created
  ON messages (flock_id, created_at DESC);

-- A DM thread is read in both directions, newest first, so each direction has an index.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_dm_sender_receiver_created
  ON direct_messages (sender_id, receiver_id, created_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_dm_receiver_sender_created
  ON direct_messages (receiver_id, sender_id, created_at DESC);

-- Without this, every DM delete scans the table for replies to it.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_dm_reply_to
  ON direct_messages (reply_to_id);

-- Check-ins at one venue in the last few minutes.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_venue_checkins_place_created
  ON venue_checkins (venue_place_id, created_at DESC);

-- Account deletion and a person's own votes.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_venue_votes_user
  ON venue_votes (user_id);

-- Every prediction looks for the nearest training venue by bounding box.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ml_venues_lat_lng
  ON ml_venues (latitude, longitude);

-- One venue's newest sensor readings.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_venue_sensor_data_place_recorded
  ON venue_sensor_data (venue_place_id, recorded_at DESC);
