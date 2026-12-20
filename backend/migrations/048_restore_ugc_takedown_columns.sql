-- The columns a takedown sets on reviews, for databases that recorded 003 before it had them.
-- @requires column venue_reviews.is_hidden
-- @requires column venue_promotions.is_hidden

ALTER TABLE venue_reviews ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN DEFAULT false;

ALTER TABLE venue_promotions ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN DEFAULT false;
