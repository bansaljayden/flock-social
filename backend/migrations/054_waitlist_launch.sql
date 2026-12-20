-- Who on the waitlist was told about the launch, and who then signed up.
ALTER TABLE waitlist ADD COLUMN IF NOT EXISTS announced_at TIMESTAMPTZ;
-- Once an account claims a waitlist row, deleting the account deletes the row.
ALTER TABLE waitlist ADD COLUMN IF NOT EXISTS converted_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE waitlist ADD COLUMN IF NOT EXISTS converted_at TIMESTAMPTZ;
