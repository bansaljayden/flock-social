-- A Roost trial stays used after the account that used it is deleted, and a subscription records
-- when it was first served.
-- @requires table roost_trial_listings
-- @requires column venue_stripe_subscriptions.served_at
CREATE TABLE IF NOT EXISTS roost_trial_listings (
  google_place_id VARCHAR(255) PRIMARY KEY,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE venue_stripe_subscriptions ADD COLUMN IF NOT EXISTS served_at TIMESTAMPTZ;

INSERT INTO roost_trial_listings (google_place_id, first_seen_at)
SELECT google_place_id, MIN(first_seen_at)
  FROM venue_stripe_subscriptions
 WHERE google_place_id IS NOT NULL
 GROUP BY google_place_id
ON CONFLICT (google_place_id) DO NOTHING;

DO $$ BEGIN
  IF to_regclass('venue_subscriptions') IS NOT NULL THEN
    INSERT INTO roost_trial_listings (google_place_id, first_seen_at)
    SELECT google_place_id, MIN(granted_at)
      FROM venue_subscriptions
     WHERE stripe_subscription_id IS NOT NULL
       AND google_place_id IS NOT NULL
     GROUP BY google_place_id
    ON CONFLICT (google_place_id) DO NOTHING;
  END IF;
END $$;
