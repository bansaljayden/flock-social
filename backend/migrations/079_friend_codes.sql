-- Friend codes are random and stored, not derived from the account.

ALTER TABLE users ADD COLUMN IF NOT EXISTS friend_code VARCHAR(16);

CREATE UNIQUE INDEX IF NOT EXISTS users_friend_code_key
  ON users (friend_code) WHERE friend_code IS NOT NULL;
