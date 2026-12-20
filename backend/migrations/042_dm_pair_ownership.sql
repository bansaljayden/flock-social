-- The two DM tables keyed by a pair of people had no link to either account, so their rows
-- outlived both. Now they go when either person does.

-- Rows already orphaned, before the constraints go on.
DELETE FROM dm_venue_votes
 WHERE user1_id NOT IN (SELECT id FROM users)
    OR user2_id NOT IN (SELECT id FROM users);

DELETE FROM dm_pinned_venues
 WHERE user1_id NOT IN (SELECT id FROM users)
    OR user2_id NOT IN (SELECT id FROM users);

-- The cascade looks rows up by these columns.
CREATE INDEX IF NOT EXISTS idx_dm_venue_votes_user2 ON dm_venue_votes(user2_id);
CREATE INDEX IF NOT EXISTS idx_dm_venue_votes_user ON dm_venue_votes(user_id);
CREATE INDEX IF NOT EXISTS idx_dm_pinned_user2 ON dm_pinned_venues(user2_id);
CREATE INDEX IF NOT EXISTS idx_dm_pinned_pinned_by ON dm_pinned_venues(pinned_by);

-- Named, so a second run is safe. Only a duplicate is ignored.
DO $$ BEGIN
  ALTER TABLE dm_venue_votes
    ADD CONSTRAINT dm_venue_votes_user1_id_fkey
    FOREIGN KEY (user1_id) REFERENCES users(id) ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE dm_venue_votes
    ADD CONSTRAINT dm_venue_votes_user2_id_fkey
    FOREIGN KEY (user2_id) REFERENCES users(id) ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE dm_pinned_venues
    ADD CONSTRAINT dm_pinned_venues_user1_id_fkey
    FOREIGN KEY (user1_id) REFERENCES users(id) ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE dm_pinned_venues
    ADD CONSTRAINT dm_pinned_venues_user2_id_fkey
    FOREIGN KEY (user2_id) REFERENCES users(id) ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
