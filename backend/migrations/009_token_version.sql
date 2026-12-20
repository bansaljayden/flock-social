-- Stamped into every session token and compared on each request, so raising it signs out every
-- session an account has.

DO $$ BEGIN
  ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0;
EXCEPTION WHEN others THEN NULL; END $$;
