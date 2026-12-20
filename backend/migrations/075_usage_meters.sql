-- The free-tier meters, kept across restarts.
CREATE TABLE IF NOT EXISTS usage_meters (
  user_id    INTEGER     NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  meter      TEXT        NOT NULL,
  period     TEXT        NOT NULL,
  used       INTEGER     NOT NULL DEFAULT 0,
  tokens     BIGINT      NOT NULL DEFAULT 0,
  venues     TEXT[]      NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, meter, period),
  CONSTRAINT usage_meters_period_shape CHECK (
    (meter = 'forecast' AND period ~ '^[0-9]{4}-[0-9]{2}$')
    OR (meter = 'birdie' AND period ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
  ),
  CONSTRAINT usage_meters_nonnegative CHECK (used >= 0 AND tokens >= 0)
);

-- Boot reads one period per meter, and the prune goes by age.
CREATE INDEX IF NOT EXISTS idx_usage_meters_meter_period ON usage_meters (meter, period);
CREATE INDEX IF NOT EXISTS idx_usage_meters_updated_at ON usage_meters (updated_at);
