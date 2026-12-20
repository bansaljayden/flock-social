-- A Roost grant belongs to one venue, and every Roost subscription stays on record.
-- @requires table venue_stripe_subscriptions
ALTER TABLE IF EXISTS venue_subscriptions ADD COLUMN IF NOT EXISTS google_place_id VARCHAR(255);

DO $$ BEGIN
  IF to_regclass('venue_subscriptions') IS NOT NULL THEN
    UPDATE venue_subscriptions vs
       SET google_place_id = vp.google_place_id
      FROM venue_profiles vp
     WHERE vp.user_id = vs.user_id
       AND vs.google_place_id IS NULL
       AND vp.google_place_id IS NOT NULL;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS venue_stripe_subscriptions (
  stripe_subscription_id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  stripe_customer_id TEXT,
  google_place_id VARCHAR(255),
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_venue_stripe_subscriptions_user
  ON venue_stripe_subscriptions (user_id);

CREATE INDEX IF NOT EXISTS idx_venue_stripe_subscriptions_place
  ON venue_stripe_subscriptions (google_place_id)
  WHERE google_place_id IS NOT NULL;

DO $$ BEGIN
  IF to_regclass('venue_subscriptions') IS NOT NULL THEN
    INSERT INTO venue_stripe_subscriptions (stripe_subscription_id, user_id, stripe_customer_id, google_place_id, first_seen_at)
    SELECT vs.stripe_subscription_id, vs.user_id, vs.stripe_customer_id, vs.google_place_id, vs.granted_at
      FROM venue_subscriptions vs
     WHERE vs.stripe_subscription_id IS NOT NULL
    ON CONFLICT (stripe_subscription_id) DO NOTHING;
  END IF;
END $$;
