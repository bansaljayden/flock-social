-- @requires table push_sends
-- @requires table push_outbox
-- @requires table push_debounce
-- @requires column device_tokens.timezone
-- What the push path has to remember across restarts. push_sends: every send and how it ended.
CREATE TABLE IF NOT EXISTS push_sends (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  push_type VARCHAR(40) NOT NULL DEFAULT 'unknown',
  -- One of PUSH_OUTCOMES in services/pushHelper.js.
  outcome VARCHAR(32) NOT NULL,
  devices_sent SMALLINT NOT NULL DEFAULT 0,
  devices_failed SMALLINT NOT NULL DEFAULT 0,
  -- Held back because it was night where the device is.
  quiet_hours BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Read by time window, or one person's history.
CREATE INDEX IF NOT EXISTS idx_push_sends_created ON push_sends (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_push_sends_user ON push_sends (user_id, created_at DESC);

-- Pushes still to be sent: one held for quiet hours, or one to try again.
CREATE TABLE IF NOT EXISTS push_outbox (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason VARCHAR(16) NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  -- The payload as it will be sent.
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  attempts SMALLINT NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- What is due.
CREATE INDEX IF NOT EXISTS idx_push_outbox_due ON push_outbox (next_attempt_at);

-- When a kind of push last went out, so a burst becomes one.
CREATE TABLE IF NOT EXISTS push_debounce (
  debounce_key TEXT PRIMARY KEY,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- The device's own time zone, for quiet hours.
ALTER TABLE device_tokens ADD COLUMN IF NOT EXISTS timezone VARCHAR(64);
