-- A guest's budget answer, beside the members'.

ALTER TABLE budget_submissions
  ADD COLUMN IF NOT EXISTS guest_rsvp_id INTEGER REFERENCES guest_rsvps(id) ON DELETE CASCADE;

-- One author per row: a member or a guest.
DO $$ BEGIN
  ALTER TABLE budget_submissions ADD CONSTRAINT budget_submissions_one_author
    CHECK (num_nonnulls(user_id, guest_rsvp_id) = 1);
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL; END $$;

-- One answer per guest.
DO $$ BEGIN
  ALTER TABLE budget_submissions ADD CONSTRAINT budget_submissions_flock_guest_key
    UNIQUE (flock_id, guest_rsvp_id);
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL; END $$;

-- Joined when the group's answers are counted.
CREATE INDEX IF NOT EXISTS idx_budget_submissions_guest
  ON budget_submissions(guest_rsvp_id) WHERE guest_rsvp_id IS NOT NULL;
