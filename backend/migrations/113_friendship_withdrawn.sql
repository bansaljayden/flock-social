-- A declined friend request that the sender has since cancelled.
-- @requires table friendships
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'public.friendships'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.friendships DROP CONSTRAINT %I', c.conname);
  END LOOP;
  ALTER TABLE public.friendships ADD CONSTRAINT friendships_status_check
    CHECK (status IN ('pending', 'accepted', 'declined', 'withdrawn'));
END $$;
