-- A venue's tier, where it came from and when it ends.

CREATE TABLE IF NOT EXISTS venue_subscriptions (
  -- One row per venue owner.
  user_id                INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,

  tier                   VARCHAR(20)  NOT NULL DEFAULT 'free',

  -- 'comp' and 'admin' are set by hand, 'stripe' by the webhook.
  source                 VARCHAR(20)  NOT NULL DEFAULT 'admin',

  -- Stripe's own status words: active, trialing and past_due keep the tier, the rest end it.
  status                 VARCHAR(32)  NOT NULL DEFAULT 'active',

  -- Why: 'founding_comp', 'paid', 'admin' or 'demo'.
  granted_reason         VARCHAR(40),

  granted_at             TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  granted_by             INTEGER      REFERENCES users(id) ON DELETE SET NULL,

  -- NULL means no end date.
  expires_at             TIMESTAMPTZ,

  stripe_customer_id     TEXT,
  stripe_subscription_id TEXT,
  stripe_price_id        TEXT,
  current_period_end     TIMESTAMPTZ,
  cancel_at              TIMESTAMPTZ,
  trial_end              TIMESTAMPTZ,

  updated_at             TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- One Stripe subscription cannot back two venue accounts.
CREATE UNIQUE INDEX IF NOT EXISTS uq_venue_subscriptions_stripe_sub
  ON venue_subscriptions(stripe_subscription_id)
  WHERE stripe_subscription_id IS NOT NULL;

-- Which grants end this month.
CREATE INDEX IF NOT EXISTS idx_venue_subscriptions_expires_at
  ON venue_subscriptions(expires_at)
  WHERE expires_at IS NOT NULL;

-- Every venue that already had a tier keeps it.
INSERT INTO venue_subscriptions (user_id, tier, source, status, granted_reason, granted_at, expires_at)
SELECT vp.user_id, vp.tier, 'admin', 'active', 'legacy_grant', COALESCE(vp.updated_at, NOW()), NULL
  FROM venue_profiles vp
 WHERE vp.tier IN ('premium', 'pro')
   AND vp.user_id IS NOT NULL
ON CONFLICT (user_id) DO NOTHING;
