-- Email verification at signup. Links are stored as a lookup key and the digest of a secret, so a
-- leaked backup holds no usable link. Accounts that already exist count as verified.

ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE users ALTER COLUMN email_verified SET DEFAULT FALSE;

ALTER TABLE users ADD COLUMN IF NOT EXISTS verified_email VARCHAR(255);

-- An existing account is trusted for the address it holds now. Only fills NULLs, so running it
-- again changes nothing.
UPDATE users SET verified_email = email
 WHERE verified_email IS NULL AND email_verified = TRUE;

CREATE TABLE IF NOT EXISTS email_verifications (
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

-- The resend limit per account, and retiring older links.
CREATE INDEX IF NOT EXISTS idx_email_verifications_user
  ON email_verifications (user_id, created_at DESC);

-- The resend limit per IP.
CREATE INDEX IF NOT EXISTS idx_email_verifications_ip
  ON email_verifications (request_ip, created_at DESC);
