-- One row per operational alert, so a restart does not send it again.
CREATE TABLE IF NOT EXISTS ops_alert_ledger (
  alert_key TEXT NOT NULL,
  sent_on DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (alert_key, sent_on)
);
