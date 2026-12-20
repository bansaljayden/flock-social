-- @requires column venue_profiles.verification_requested_at
-- When a venue owner asked to be verified.
ALTER TABLE venue_profiles ADD COLUMN IF NOT EXISTS verification_requested_at TIMESTAMPTZ;
