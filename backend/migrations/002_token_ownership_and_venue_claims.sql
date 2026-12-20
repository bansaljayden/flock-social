-- A push token belongs to one account: keep the newest registration of each, then enforce it.
DELETE FROM device_tokens older
USING device_tokens newer
WHERE older.token = newer.token
  AND older.id < newer.id;

CREATE UNIQUE INDEX IF NOT EXISTS uq_device_tokens_token ON device_tokens (token);

-- One verified owner per Google place, so a second claim can never publish as the verified venue.
CREATE UNIQUE INDEX IF NOT EXISTS uq_venue_profiles_verified_place
  ON venue_profiles (google_place_id)
  WHERE verified = true;
