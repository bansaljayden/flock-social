-- A refused Roost purchase is owed its refund until it is paid back, and cannot also be delivered.
-- @requires table roost_refused_purchases
-- @requires column venue_stripe_subscriptions.refused_at
CREATE TABLE IF NOT EXISTS roost_refused_purchases (
  stripe_subscription_id TEXT PRIMARY KEY,
  stripe_checkout_session_id TEXT,
  stripe_invoice_id TEXT,
  reason VARCHAR(32) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);

DO $$ BEGIN
  ALTER TABLE roost_refused_purchases ADD CONSTRAINT roost_refused_purchases_reason
    CHECK (reason IN ('claim_not_verified', 'account_deleted'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Refusals still owed something.
CREATE INDEX IF NOT EXISTS idx_roost_refused_purchases_open
  ON roost_refused_purchases (created_at)
  WHERE finished_at IS NULL;

ALTER TABLE venue_stripe_subscriptions ADD COLUMN IF NOT EXISTS refused_at TIMESTAMPTZ;
