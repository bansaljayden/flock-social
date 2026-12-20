-- A guest's RSVP name is public text, so a moderator can hide one without freeing its place in the
-- plan.

DO $$ BEGIN
  ALTER TABLE guest_rsvps ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN DEFAULT false;
EXCEPTION WHEN others THEN NULL; END $$;
