-- What a provider's invoice really came to, beside the estimate.
CREATE TABLE IF NOT EXISTS cost_reconciled (
  line_id        TEXT PRIMARY KEY,
  usd_per_month  NUMERIC(10, 2) NOT NULL CHECK (usd_per_month >= 0),
  as_of          DATE NOT NULL,
  note           TEXT,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by     INTEGER
);
