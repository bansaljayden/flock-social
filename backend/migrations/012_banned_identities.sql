-- Keyed digests of a banned account's email, phone and sign-in identity, written when that account
-- is deleted, so signing up again does not lift the ban. Nothing readable is stored, and a row
-- stops counting 12 months after the deletion.

-- TEXT and not CHAR(64): a text parameter cannot use an index on a CHAR column.
CREATE TABLE IF NOT EXISTS banned_identities (
  id SERIAL PRIMARY KEY,
  email_hash TEXT,
  phone_hash TEXT,
  oauth_hash TEXT,
  -- For whoever handles an appeal. Retention runs on expires_at.
  banned_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Lookups require expires_at > NOW(), so retention holds even if the purge never runs.
  expires_at TIMESTAMPTZ NOT NULL
);

-- A row with no digest could never match anything.
DO $$ BEGIN
  ALTER TABLE banned_identities ADD CONSTRAINT banned_identities_has_identity
    CHECK (email_hash IS NOT NULL OR phone_hash IS NOT NULL OR oauth_hash IS NOT NULL);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Signup looks up all three digests in one query.
CREATE INDEX IF NOT EXISTS idx_banned_identities_email ON banned_identities(email_hash) WHERE email_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_banned_identities_phone ON banned_identities(phone_hash) WHERE phone_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_banned_identities_oauth ON banned_identities(oauth_hash) WHERE oauth_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_banned_identities_expires ON banned_identities(expires_at);
