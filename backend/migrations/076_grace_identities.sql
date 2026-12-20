-- The free first week is once per identity, so a new account on the same one does not get another.

CREATE TABLE IF NOT EXISTS grace_spent_identities (
  id BIGSERIAL PRIMARY KEY,
  email_hash TEXT,
  oauth_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

-- A row with no digest could never match anything.
DO $$ BEGIN
  ALTER TABLE grace_spent_identities ADD CONSTRAINT grace_spent_identities_has_identity
    CHECK (email_hash IS NOT NULL OR oauth_hash IS NOT NULL);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS idx_grace_spent_identities_email ON grace_spent_identities(email_hash) WHERE email_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_grace_spent_identities_oauth ON grace_spent_identities(oauth_hash) WHERE oauth_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_grace_spent_identities_expires ON grace_spent_identities(expires_at);

-- Accounts made before this keep whatever is left of their week.
ALTER TABLE users ADD COLUMN IF NOT EXISTS grace_forfeited BOOLEAN NOT NULL DEFAULT FALSE;
