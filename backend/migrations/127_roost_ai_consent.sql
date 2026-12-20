-- When a venue owner agreed to Roost sending typed questions to Google's Gemini.
-- @requires column users.roost_ai_consent_at

ALTER TABLE users ADD COLUMN IF NOT EXISTS roost_ai_consent_at TIMESTAMPTZ;
