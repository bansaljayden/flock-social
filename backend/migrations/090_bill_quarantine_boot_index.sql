-- @noTransaction
-- Holds only the bills the quarantine at boot would change, normally none.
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
      AND c.relname = 'idx_bill_splits_legacy_unquarantined'
  LOOP
    EXECUTE format('DROP INDEX IF EXISTS public.%I', r.relname);
  END LOOP;
END $$;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_bill_splits_legacy_unquarantined
  ON bill_splits (id)
  WHERE quarantined = false
    AND (created_at IS NULL OR created_at < TIMESTAMPTZ '2026-08-27 04:00:00+00');
