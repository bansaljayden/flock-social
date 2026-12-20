-- The Stripe customer behind a venue's Roost subscription.
ALTER TABLE venue_profiles ADD COLUMN IF NOT EXISTS stripe_customer_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_venue_profiles_stripe_customer_id
  ON venue_profiles (stripe_customer_id) WHERE stripe_customer_id IS NOT NULL;
