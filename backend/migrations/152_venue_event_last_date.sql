-- @requires column venue_events.last_date
-- The last date of a weekly night that ends, as 'YYYY-MM-DD' like event_date. Null is on for good.

ALTER TABLE venue_events ADD COLUMN IF NOT EXISTS last_date TEXT;
