-- @requires column venue_feedback.observed_at
-- The moment a crowd report is about, when that is not when it was sent.

ALTER TABLE venue_feedback ADD COLUMN IF NOT EXISTS observed_at TIMESTAMPTZ;
