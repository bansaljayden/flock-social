-- A guest's RSVP can be reported.

DO $$ BEGIN
  ALTER TABLE content_reports DROP CONSTRAINT IF EXISTS content_reports_content_type_check;
  ALTER TABLE content_reports ADD CONSTRAINT content_reports_content_type_check
    CHECK (content_type IN ('flock_message','dm','profile','story','venue_review','venue_promotion','guest_rsvp'));
EXCEPTION WHEN others THEN NULL; END $$;
