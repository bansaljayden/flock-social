-- Two choices on an account: only friends may invite it, and whether it appears in suggestions.
-- @requires column users.invites_friends_only
-- @requires column users.show_in_suggestions

ALTER TABLE users ADD COLUMN IF NOT EXISTS invites_friends_only BOOLEAN;
ALTER TABLE users ADD COLUMN IF NOT EXISTS show_in_suggestions BOOLEAN;
