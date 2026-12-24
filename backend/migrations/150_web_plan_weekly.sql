-- @requires column flocks.web_weekly_zone
-- A plan started on the website that is on every week keeps one link: services/flockSweep.js moves
-- it to its next date. The column holds the time zone its hour is kept in, NULL for a plan that is
-- on once. A guest who has not answered for the new date is 'none'.

ALTER TABLE flocks ADD COLUMN IF NOT EXISTS web_weekly_zone VARCHAR(64);

DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'public.guest_rsvps'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) ILIKE '%status%'
       AND pg_get_constraintdef(oid) NOT LIKE '%''none''%'
  LOOP
    EXECUTE format('ALTER TABLE public.guest_rsvps DROP CONSTRAINT %I', c.conname);
  END LOOP;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.guest_rsvps'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%''none''%'
  ) THEN
    ALTER TABLE public.guest_rsvps ADD CONSTRAINT guest_rsvps_status_check
      CHECK (status IN ('in', 'out', 'none'));
  END IF;
END $$;
