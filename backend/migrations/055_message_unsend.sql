-- When the sender took a message back. The row stays, because a reported message is evidence.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS sender_deleted_at TIMESTAMPTZ;
ALTER TABLE direct_messages ADD COLUMN IF NOT EXISTS sender_deleted_at TIMESTAMPTZ;
