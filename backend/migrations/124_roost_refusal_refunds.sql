-- Each refund is reserved before Stripe is asked. A refusal closes when its refunds add up to the
-- payment, and opens again if one of them fails later.
-- @requires column roost_refused_purchases.stripe_payment_intent_id
-- @requires column roost_refused_purchases.stripe_refund_id
-- @requires column roost_refused_purchases.refund_attempt
-- @requires column roost_refused_purchases.refund_attempt_amount
-- @requires column roost_refused_purchases.refund_attempt_key
-- @requires column roost_refused_purchases.refund_attempt_outcome
ALTER TABLE roost_refused_purchases ADD COLUMN IF NOT EXISTS stripe_payment_intent_id TEXT;
ALTER TABLE roost_refused_purchases ADD COLUMN IF NOT EXISTS stripe_refund_id TEXT;
ALTER TABLE roost_refused_purchases ADD COLUMN IF NOT EXISTS refund_attempt INTEGER NOT NULL DEFAULT 0;
ALTER TABLE roost_refused_purchases ADD COLUMN IF NOT EXISTS refund_attempt_amount INTEGER;
ALTER TABLE roost_refused_purchases ADD COLUMN IF NOT EXISTS refund_attempt_key TEXT;
ALTER TABLE roost_refused_purchases ADD COLUMN IF NOT EXISTS refund_attempt_outcome VARCHAR(16);
