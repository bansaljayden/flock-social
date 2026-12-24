-- @requires table venue_place_spots
-- Where each verified venue is (services/venuesOnFlock.js). Google lets coordinates be kept for
-- 30 days, so a row is read again before that and deleted at it. A row with no coordinates is a
-- listing that has none.

CREATE TABLE IF NOT EXISTS venue_place_spots (
  google_place_id VARCHAR(255) PRIMARY KEY,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  located_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
