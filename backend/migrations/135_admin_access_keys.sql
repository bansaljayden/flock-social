-- @requires table admin_access_keys
-- @requires table admin_key_uses
-- @requires column admin_access_keys.session_version
-- @requires column admin_access_keys.approved_at
-- @requires column admin_access_keys.approval_hash
-- Keys for tools that call the admin routes, and a log of every use. Only a digest of a key is
-- stored.

CREATE TABLE IF NOT EXISTS admin_access_keys (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  key_hash TEXT NOT NULL CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  scopes TEXT[] NOT NULL DEFAULT ARRAY['admin']::text[]
    CHECK (cardinality(scopes) >= 1 AND scopes <@ ARRAY['admin']::text[]),
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_ip TEXT CHECK (created_ip IS NULL OR char_length(created_ip) <= 64),
  session_version INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '90 days'),
  approved_at TIMESTAMPTZ,
  approved_via TEXT CHECK (approved_via IS NULL OR approved_via IN ('session', 'email')),
  approved_ip TEXT CHECK (approved_ip IS NULL OR char_length(approved_ip) <= 64),
  approval_hash TEXT CHECK (approval_hash IS NULL OR approval_hash ~ '^[0-9a-f]{64}$'),
  approval_expires_at TIMESTAMPTZ,
  approval_used_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  last_used_ip TEXT CHECK (last_used_ip IS NULL OR char_length(last_used_ip) <= 64),
  revoked_at TIMESTAMPTZ,
  revoked_via TEXT CHECK (revoked_via IS NULL OR revoked_via IN ('session', 'key', 'email')),
  CONSTRAINT admin_access_keys_expiry_check
    CHECK (expires_at > created_at AND expires_at <= created_at + INTERVAL '180 days'),
  CONSTRAINT admin_access_keys_revoked_check
    CHECK ((revoked_at IS NULL) = (revoked_via IS NULL)),
  CONSTRAINT admin_access_keys_approved_check
    CHECK ((approved_at IS NULL) = (approved_via IS NULL)),
  -- A key approved by email must have gone through its link.
  CONSTRAINT admin_access_keys_approval_check
    CHECK ((approval_hash IS NULL) = (approval_expires_at IS NULL)
       AND (approved_via IS DISTINCT FROM 'email' OR approval_hash IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS admin_access_keys_key_hash_key ON admin_access_keys (key_hash);
CREATE UNIQUE INDEX IF NOT EXISTS admin_access_keys_approval_hash_key
  ON admin_access_keys (approval_hash) WHERE approval_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_admin_access_keys_created_by ON admin_access_keys (created_by);

CREATE TABLE IF NOT EXISTS admin_key_uses (
  id BIGSERIAL PRIMARY KEY,
  key_id INTEGER NOT NULL REFERENCES admin_access_keys(id) ON DELETE CASCADE,
  used_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  method TEXT NOT NULL CHECK (char_length(method) BETWEEN 1 AND 10),
  route TEXT NOT NULL CHECK (char_length(route) BETWEEN 1 AND 200),
  status SMALLINT CHECK (status IS NULL OR status BETWEEN 100 AND 599),
  ip TEXT CHECK (ip IS NULL OR char_length(ip) <= 64),
  refused TEXT CHECK (refused IS NULL OR refused IN ('expired', 'revoked', 'ended', 'route', 'pending', 'unapproved'))
);

CREATE INDEX IF NOT EXISTS idx_admin_key_uses_key_time ON admin_key_uses (key_id, used_at DESC);
