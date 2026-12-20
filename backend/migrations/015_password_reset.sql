-- Password reset links, stored like the verification links in 011: a lookup key and the digest of
-- a secret. A link dies with the address it was mailed to. Requests are counted in a table of
-- their own, whether or not the address has an account, so the limit gives nothing away.

CREATE TABLE IF NOT EXISTS password_resets (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  selector VARCHAR(64) NOT NULL UNIQUE,
  verifier_hash VARCHAR(64) NOT NULL,
  email VARCHAR(255) NOT NULL,
  request_ip VARCHAR(64),
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Every new link and every reset retires the older links.
CREATE INDEX IF NOT EXISTS idx_password_resets_user
  ON password_resets (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS password_reset_requests (
  id SERIAL PRIMARY KEY,
  email_key VARCHAR(64) NOT NULL,
  request_ip VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_password_reset_requests_email
  ON password_reset_requests (email_key, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_password_reset_requests_ip
  ON password_reset_requests (request_ip, created_at DESC);
