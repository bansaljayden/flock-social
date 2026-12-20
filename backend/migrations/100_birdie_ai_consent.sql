-- When a person agreed to Birdie sending their data to Google's Gemini.
-- @requires column users.birdie_ai_consent_at

ALTER TABLE users ADD COLUMN IF NOT EXISTS birdie_ai_consent_at TIMESTAMPTZ;
