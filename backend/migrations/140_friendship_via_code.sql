-- @requires column friendships.via_code
-- Whether a friend request came through the person's own code.

ALTER TABLE friendships ADD COLUMN IF NOT EXISTS via_code BOOLEAN NOT NULL DEFAULT FALSE;
