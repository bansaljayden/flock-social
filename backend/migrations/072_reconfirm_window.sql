-- The "still in?" question on the night, and when each member and guest answered it.

ALTER TABLE flocks ADD COLUMN IF NOT EXISTS reconfirm_opened_at TIMESTAMPTZ;
ALTER TABLE flock_members ADD COLUMN IF NOT EXISTS reconfirmed_at TIMESTAMPTZ;
ALTER TABLE guest_rsvps ADD COLUMN IF NOT EXISTS reconfirmed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_flocks_reconfirm_due
  ON flocks (event_time) WHERE status = 'confirmed' AND reconfirm_opened_at IS NULL;
