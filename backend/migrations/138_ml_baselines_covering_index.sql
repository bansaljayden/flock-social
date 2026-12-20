-- @noTransaction
-- Covers the crowd model's nearby-venue read, so it never touches the table.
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
      AND c.relname = 'idx_ml_baselines_place_dow_hour_cover'
  LOOP
    EXECUTE format('DROP INDEX IF EXISTS public.%I', r.relname);
  END LOOP;
END $$;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ml_baselines_place_dow_hour_cover
  ON ml_venue_baselines (google_place_id, day_of_week, hour) INCLUDE (baseline);
