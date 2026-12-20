-- The last message each member has read in a plan's chat, so unread dots survive a reload.
ALTER TABLE flock_members ADD COLUMN IF NOT EXISTS last_read_message_id INTEGER NOT NULL DEFAULT 0;
