-- An invite link expires 14 days after it was made, or 7 days after the plan's time if that is
-- later.

DO $$ BEGIN
  ALTER TABLE flock_invite_links ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
EXCEPTION WHEN others THEN NULL; END $$;

UPDATE flock_invite_links il
SET expires_at = GREATEST(
      COALESCE(il.created_at, NOW()) + INTERVAL '14 days',
      COALESCE(f.event_time, COALESCE(il.created_at, NOW())) + INTERVAL '7 days'
    )
FROM flocks f
WHERE f.id = il.flock_id
  AND il.expires_at IS NULL;

-- Anything the join above missed.
UPDATE flock_invite_links
SET expires_at = COALESCE(created_at, NOW()) + INTERVAL '14 days'
WHERE expires_at IS NULL;

ALTER TABLE flock_invite_links ALTER COLUMN expires_at SET DEFAULT NOW() + INTERVAL '14 days';
ALTER TABLE flock_invite_links ALTER COLUMN expires_at SET NOT NULL;

-- For the clean-up of expired links; the lookup itself goes by token.
CREATE INDEX IF NOT EXISTS idx_invite_links_expires ON flock_invite_links(expires_at);
