-- Venue events can be reported and hidden like other public content.

ALTER TABLE venue_events ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN DEFAULT false;

ALTER TABLE content_reports DROP CONSTRAINT IF EXISTS content_reports_content_type_check;

ALTER TABLE content_reports ADD CONSTRAINT content_reports_content_type_check
  CHECK (content_type IN (
    'flock_message',
    'dm',
    'profile',
    'story',
    'venue_review',
    'venue_promotion',
    'guest_rsvp',
    'venue_event'
  ));
