-- @noTransaction
-- Indexes for busy reads, built without a write lock (008 explains the cleanup).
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
        'idx_messages_flock_id_desc',
        'idx_users_banned',
        'idx_dm_sender_receiver_id',
        'idx_dm_receiver_sender_id',
        'idx_pinned_messages_message'
      ])
  LOOP
    EXECUTE format('DROP INDEX IF EXISTS public.%I', r.relname);
  END LOOP;
END $$;

-- Chat history and unread counts page by id, not by created_at.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_messages_flock_id_desc
  ON messages (flock_id, id DESC);

-- Nearly every request asks who is banned, and few rows are.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_users_banned
  ON users (id) WHERE is_banned IS TRUE;

-- The same for direct messages, one index per direction.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_dm_sender_receiver_id
  ON direct_messages (sender_id, receiver_id, id DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_dm_receiver_sender_id
  ON direct_messages (receiver_id, sender_id, id DESC);

-- Deleting a message looks up its pins.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_pinned_messages_message
  ON pinned_messages (message_id);
