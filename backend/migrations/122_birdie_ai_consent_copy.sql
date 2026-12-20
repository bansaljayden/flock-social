-- Which wording of Birdie's question the person said yes to.
-- @requires column users.birdie_ai_consent_copy

ALTER TABLE users ADD COLUMN IF NOT EXISTS birdie_ai_consent_copy SMALLINT;
