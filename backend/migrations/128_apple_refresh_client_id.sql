-- Which Apple client issued the stored refresh token, since only that client can use it.
-- @requires column users.apple_refresh_client_id

ALTER TABLE users ADD COLUMN IF NOT EXISTS apple_refresh_client_id VARCHAR(255);
