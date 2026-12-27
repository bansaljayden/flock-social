-- @requires table venue_link_claims
-- @requires column venue_link_claims.token_version
-- The venue whose own link an account signed up from, while its address waits to be confirmed. The
-- link's token is never here: invite_id is the hash data/venueInvites.json already lists it under,
-- so a link that is withdrawn takes its claim with it. token_version is the account's at sign-up.

CREATE TABLE IF NOT EXISTS venue_link_claims (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  invite_id TEXT NOT NULL,
  google_place_id TEXT NOT NULL,
  business_name TEXT NOT NULL,
  category TEXT,
  location TEXT,
  token_version INTEGER NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_venue_link_claims_expires ON venue_link_claims (expires_at);
