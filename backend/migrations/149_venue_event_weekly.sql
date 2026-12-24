-- @requires column venue_events.repeats_weekly
-- A night that is on every week. event_date is its first date; the next one is worked out on read
-- (nextWeeklyDay in utils/venueEventDate.js).

ALTER TABLE venue_events ADD COLUMN IF NOT EXISTS repeats_weekly BOOLEAN NOT NULL DEFAULT false;
