-- @noTransaction
-- Indexes for stories and reports, built without a write lock (008 explains the cleanup).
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
        'idx_stories_user_created',
        'idx_content_reports_content'
      ])
  LOOP
    EXECUTE format('DROP INDEX IF EXISTS public.%I', r.relname);
  END LOOP;
END $$;

-- The story feed, newest first.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_stories_user_created
  ON stories (user_id, created_at DESC);

-- Open reports on one piece of content, checked before a story is deleted or expires.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_content_reports_content
  ON content_reports (content_type, content_id);
