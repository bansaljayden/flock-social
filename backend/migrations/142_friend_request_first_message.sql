-- @requires column friendships.first_message
-- @requires column friendships.first_message_client_id
-- @requires column friendships.first_message_at
-- @requires column friendships.first_message_hidden
-- @requires column friendships.asked_at
-- The one message a friend request can carry.

ALTER TABLE friendships ADD COLUMN IF NOT EXISTS first_message TEXT;
ALTER TABLE friendships ADD COLUMN IF NOT EXISTS first_message_client_id VARCHAR(64);
ALTER TABLE friendships ADD COLUMN IF NOT EXISTS first_message_at TIMESTAMP;
ALTER TABLE friendships ADD COLUMN IF NOT EXISTS first_message_hidden BOOLEAN;
ALTER TABLE friendships ADD COLUMN IF NOT EXISTS asked_at TIMESTAMP;
