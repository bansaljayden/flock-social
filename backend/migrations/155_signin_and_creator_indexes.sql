-- @noTransaction
-- Sign-in finds an account by lower-cased email or by its Google or Apple id, and a person's own
-- plans are read by who made them (008 explains the cleanup).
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
        'idx_users_lower_email',
        'idx_users_oauth_provider_id',
        'idx_flocks_creator_id'
      ])
  LOOP
    EXECUTE format('DROP INDEX IF EXISTS public.%I', r.relname);
  END LOOP;
END $$;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_users_lower_email
  ON users (LOWER(email));

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_users_oauth_provider_id
  ON users (oauth_provider, oauth_id)
  WHERE oauth_id IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_flocks_creator_id
  ON flocks (creator_id);
