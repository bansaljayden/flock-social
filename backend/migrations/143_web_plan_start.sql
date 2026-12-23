-- @requires column guest_rsvps.is_host
-- @requires column flocks.web_ip_hash
-- A plan started on the website before its host has an account: the host is a guest row.

ALTER TABLE guest_rsvps ADD COLUMN IF NOT EXISTS is_host BOOLEAN NOT NULL DEFAULT FALSE;

CREATE UNIQUE INDEX IF NOT EXISTS idx_guest_rsvps_one_host
  ON guest_rsvps (flock_id) WHERE is_host;

ALTER TABLE flocks ADD COLUMN IF NOT EXISTS web_ip_hash TEXT;

CREATE INDEX IF NOT EXISTS idx_flocks_web_ip_hash
  ON flocks (web_ip_hash, created_at) WHERE web_ip_hash IS NOT NULL;
