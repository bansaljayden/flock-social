-- @noTransaction
-- Indexes for the venue dashboard and the report form, built without a write lock (008 explains
-- the cleanup).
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
        'idx_venue_promotions_owner',
        'idx_venue_events_owner',
        'idx_content_reports_reporter'
      ])
  LOOP
    EXECUTE format('DROP INDEX IF EXISTS public.%I', r.relname);
  END LOOP;
END $$;

-- A venue owner's own promotions.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_venue_promotions_owner
  ON venue_promotions (venue_user_id);

-- A venue owner's own events.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_venue_events_owner
  ON venue_events (venue_user_id);

-- Every new report looks for an earlier one by the same person.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_content_reports_reporter
  ON content_reports (reporter_id, content_type);
