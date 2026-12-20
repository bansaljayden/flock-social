-- @requires column messages.client_id
-- @requires column direct_messages.client_id
-- The sender's own id for a message, so a retry does not post it twice.

ALTER TABLE messages ADD COLUMN IF NOT EXISTS client_id VARCHAR(64);
ALTER TABLE direct_messages ADD COLUMN IF NOT EXISTS client_id VARCHAR(64);

CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_sender_client_id
  ON messages (sender_id, client_id) WHERE client_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_direct_messages_sender_client_id
  ON direct_messages (sender_id, client_id) WHERE client_id IS NOT NULL;
