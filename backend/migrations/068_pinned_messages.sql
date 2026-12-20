-- Messages pinned in a plan's chat.

CREATE TABLE IF NOT EXISTS pinned_messages (
  id SERIAL PRIMARY KEY,
  flock_id INTEGER NOT NULL REFERENCES flocks(id) ON DELETE CASCADE,
  -- A pin goes with the message it points at.
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  -- A pin stays when the person who pinned it leaves.
  pinned_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- One pin per message.
CREATE UNIQUE INDEX IF NOT EXISTS idx_pinned_messages_unique
  ON pinned_messages (flock_id, message_id);

-- One plan's pins, oldest first.
CREATE INDEX IF NOT EXISTS idx_pinned_messages_flock
  ON pinned_messages (flock_id, created_at);
