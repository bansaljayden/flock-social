-- The confirmation email a web buyer of Flock Pro gets, once per checkout.

CREATE TABLE IF NOT EXISTS pro_purchase_acknowledgments (
  session_id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emailed_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$ BEGIN
  ALTER TABLE pro_purchase_acknowledgments ADD CONSTRAINT pro_purchase_acknowledgments_session_shape
    CHECK (session_id ~ '^cs_[A-Za-z0-9_]+$');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS idx_pro_purchase_acknowledgments_user ON pro_purchase_acknowledgments (user_id);
