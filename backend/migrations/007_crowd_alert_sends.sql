-- One row per alert, claimed before its push goes out, so a restart or a second process never
-- sends it twice.
CREATE TABLE IF NOT EXISTS crowd_alert_sends (
  flock_id INTEGER NOT NULL REFERENCES flocks(id) ON DELETE CASCADE,
  alert_type VARCHAR(30) NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (flock_id, alert_type)
);

-- For the prune of markers older than 7 days.
CREATE INDEX IF NOT EXISTS idx_crowd_alert_sends_sent_at ON crowd_alert_sends(sent_at);
