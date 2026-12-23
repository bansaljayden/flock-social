-- @requires table web_plan_starts
-- @requires column web_plan_starts.address_hash
-- One row for each plan started on the website, so the limits are counted apart from the plan.

CREATE TABLE IF NOT EXISTS web_plan_starts (
  id BIGSERIAL PRIMARY KEY,
  address_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_web_plan_starts_address
  ON web_plan_starts (address_hash, created_at);

CREATE INDEX IF NOT EXISTS idx_web_plan_starts_created
  ON web_plan_starts (created_at);
