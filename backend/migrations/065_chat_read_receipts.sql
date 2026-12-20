-- @noTransaction
-- Read receipts: when a DM was delivered and opened, and how far each member has read in a plan.
-- @requires column direct_messages.delivered_at
-- @requires column direct_messages.opened_at
-- @requires column flock_members.last_delivered_message_id
-- @requires column flock_members.last_opened_message_id

ALTER TABLE direct_messages ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;
ALTER TABLE direct_messages ADD COLUMN IF NOT EXISTS opened_at TIMESTAMPTZ;

-- 0 and not NULL, because every read is a comparison.
ALTER TABLE flock_members ADD COLUMN IF NOT EXISTS last_delivered_message_id INTEGER NOT NULL DEFAULT 0;
ALTER TABLE flock_members ADD COLUMN IF NOT EXISTS last_opened_message_id INTEGER NOT NULL DEFAULT 0;

-- A build that died partway leaves an invalid index, so drop it first (see 008).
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
      AND c.relname = 'idx_dm_receipts_pending'
  LOOP
    EXECUTE format('DROP INDEX IF EXISTS public.%I', r.relname);
  END LOOP;
END $$;

-- DMs nobody has opened yet, which both receipts read.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_dm_receipts_pending
  ON direct_messages (receiver_id, id)
  WHERE opened_at IS NULL;
