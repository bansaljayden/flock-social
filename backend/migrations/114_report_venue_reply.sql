-- A venue's reply to a review can be reported on its own.
-- @requires column venue_reviews.venue_reply_hidden
ALTER TABLE venue_reviews ADD COLUMN IF NOT EXISTS venue_reply_hidden BOOLEAN NOT NULL DEFAULT false;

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
    'venue_event',
    'venue_reply'
  ));
