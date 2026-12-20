-- @noTransaction
-- A check-in tag's link is signed, and a tap without the signature is stored as 'nfc_unverified',
-- which feedback does not trust. The constraint is added NOT VALID and validated in a transaction
-- of its own, so neither step holds a long lock.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE table_name = 'venue_checkins' AND constraint_name = 'venue_checkins_checkin_source_check'
  ) THEN
    ALTER TABLE venue_checkins DROP CONSTRAINT venue_checkins_checkin_source_check;
  END IF;
END $$;

ALTER TABLE venue_checkins
  ADD CONSTRAINT venue_checkins_checkin_source_check
  CHECK (checkin_source IN ('nfc', 'nfc_unverified', 'manual', 'gps')) NOT VALID;

ALTER TABLE venue_checkins
  VALIDATE CONSTRAINT venue_checkins_checkin_source_check;
