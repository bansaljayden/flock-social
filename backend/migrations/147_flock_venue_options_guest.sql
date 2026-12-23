-- @requires column flock_venue_options.added_by_guest
-- A place put up by the guest who started a plan on the website, until an account keeps the plan
-- and takes the place over. At least one owner and not exactly one: the server version before this
-- one sets added_by without clearing added_by_guest. A row with both is the account's.

ALTER TABLE flock_venue_options ALTER COLUMN added_by DROP NOT NULL;

ALTER TABLE flock_venue_options
  ADD COLUMN IF NOT EXISTS added_by_guest INTEGER REFERENCES guest_rsvps(id) ON DELETE CASCADE;

DO $$ BEGIN
  ALTER TABLE flock_venue_options ADD CONSTRAINT flock_venue_options_owned
    CHECK (added_by IS NOT NULL OR added_by_guest IS NOT NULL);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS idx_flock_venue_options_added_by_guest
  ON flock_venue_options (added_by_guest) WHERE added_by_guest IS NOT NULL;
