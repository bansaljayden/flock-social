-- A short self-description for the profile card.

DO $$ BEGIN
  ALTER TABLE users ADD COLUMN IF NOT EXISTS bio TEXT;
EXCEPTION WHEN others THEN NULL; END $$;
