-- Being found by phone number is opt-in, and the match runs on a keyed digest of the number.

-- A keyed digest of the number in E.164 form.
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_hash TEXT;

-- Off until the person turns it on.
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_discoverable BOOLEAN NOT NULL DEFAULT FALSE;

-- When they last turned it on.
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_discoverable_at TIMESTAMPTZ;

-- Only people who can be found are in the index.
CREATE INDEX IF NOT EXISTS idx_users_phone_hash_discoverable
  ON users (phone_hash)
  WHERE phone_discoverable AND phone_hash IS NOT NULL;
