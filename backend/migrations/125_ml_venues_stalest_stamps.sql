-- @noTransaction
-- When a venue's name got no answer from BestTime, and the collection time of rows that never had
-- one, so collectWeekly --order=stalest starts with the right venues.
-- @requires column ml_venues.besttime_name_unanswered_at

ALTER TABLE ml_venues ADD COLUMN IF NOT EXISTS besttime_name_unanswered_at TIMESTAMPTZ;

UPDATE ml_venues v
   SET last_collected_at = w.newest
  FROM (SELECT t.venue_id, MAX(t.collected_at) AS newest
          FROM ml_training_data t
         WHERE t.collection_mode = 'weekly'
           AND t.collected_at IS NOT NULL
           AND t.venue_id IN (SELECT n.id FROM ml_venues n WHERE n.last_collected_at IS NULL)
         GROUP BY t.venue_id) w
 WHERE v.id = w.venue_id
   AND v.last_collected_at IS NULL;
