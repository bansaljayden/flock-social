-- @noTransaction
-- Indexes for sequential scans on busy paths, built without a write lock (008 explains the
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
        'idx_messages_sender',
        'idx_flocks_venue_id',
        'idx_flocks_status_event_time',
        'idx_venue_feedback_user_created',
        'idx_venue_votes_venue'
      ])
  LOOP
    EXECUTE format('DROP INDEX IF EXISTS public.%I', r.relname);
  END LOOP;
END $$;

-- Profile stats and account deletion read messages by sender.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_messages_sender
  ON messages (sender_id);

-- Check-ins and venue rooms look plans up by place. Plans with no place yet stay out of the index.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_flocks_venue_id
  ON flocks (venue_id)
  WHERE venue_id IS NOT NULL;

-- The crowd alert sweep reads confirmed plans in the next few hours.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_flocks_status_event_time
  ON flocks (status, event_time);

-- A person's feedback limits are read while a lock is held.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_venue_feedback_user_created
  ON venue_feedback (user_id, created_at DESC);

-- The venue dashboard joins votes by place.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_venue_votes_venue
  ON venue_votes (venue_id)
  WHERE venue_id IS NOT NULL;
