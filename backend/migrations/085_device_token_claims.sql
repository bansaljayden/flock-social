-- @requires column device_tokens.signed_in_at
-- @requires column device_tokens.timezone_reported_at
-- @requires column push_outbox.token_ids
-- When a device signed in, when it last gave its time zone, and which devices a queued push is
-- still owed to.

ALTER TABLE device_tokens ADD COLUMN IF NOT EXISTS signed_in_at TIMESTAMPTZ;
ALTER TABLE device_tokens ADD COLUMN IF NOT EXISTS timezone_reported_at TIMESTAMPTZ;
ALTER TABLE push_outbox ADD COLUMN IF NOT EXISTS token_ids INTEGER[];
