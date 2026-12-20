-- What ended a Stripe subscription early, so a later webhook does not bring it back.
-- @requires table stripe_subscription_endings
CREATE TABLE IF NOT EXISTS stripe_subscription_endings (
  id BIGSERIAL PRIMARY KEY,
  cause VARCHAR(16) NOT NULL,
  source_id TEXT NOT NULL,
  stripe_subscription_id TEXT NOT NULL,
  stripe_invoice_id TEXT,
  stripe_charge_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$ BEGIN
  ALTER TABLE stripe_subscription_endings ADD CONSTRAINT stripe_subscription_endings_cause
    CHECK (cause IN ('dispute', 'refund'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_stripe_subscription_endings_source
  ON stripe_subscription_endings (cause, source_id, stripe_subscription_id);

-- Has this subscription been ended.
CREATE INDEX IF NOT EXISTS idx_stripe_subscription_endings_subscription
  ON stripe_subscription_endings (stripe_subscription_id);
