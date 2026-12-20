-- The notice that Roost has a price, emailed once to each venue account made before it had one.

CREATE TABLE IF NOT EXISTS venue_roost_notices (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  emailed_at TIMESTAMPTZ NOT NULL,
  charge_not_before TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$ BEGIN
  ALTER TABLE venue_roost_notices ADD CONSTRAINT venue_roost_notices_window
    CHECK (charge_not_before >= emailed_at);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
