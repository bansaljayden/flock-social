-- One ml_venues row per BestTime venue. review_count no longer defaults to 0: NULL means Google
-- was never asked, and 0 means it answered none.

ALTER TABLE ml_venues ALTER COLUMN review_count DROP DEFAULT;

UPDATE ml_venues
   SET review_count = NULL,
       updated_at = NOW()
 WHERE google_place_id LIKE 'bt\_%' ESCAPE '\'
   AND review_count = 0
   AND rating IS NULL;

DO $$
DECLARE
  dup_groups INTEGER;
  dup_rows INTEGER;
BEGIN
  SELECT COUNT(*), COALESCE(SUM(n), 0)
    INTO dup_groups, dup_rows
    FROM (
      SELECT COUNT(*) AS n
        FROM ml_venues
       WHERE besttime_venue_id IS NOT NULL
       GROUP BY besttime_venue_id
      HAVING COUNT(*) > 1
    ) g;

  IF dup_groups > 0 THEN
    RAISE NOTICE '060: ml_venues_besttime_venue_id_uniq NOT built. % BestTime venue ids are held by % ml_venues rows between them. Run scripts/ml/repairBestTimeDiscoveredVenues.js (report only), then --commit; it merges the groups and builds this index itself.',
      dup_groups, dup_rows;
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS ml_venues_besttime_venue_id_uniq
      ON ml_venues (besttime_venue_id)
      WHERE besttime_venue_id IS NOT NULL;
    RAISE NOTICE '060: ml_venues_besttime_venue_id_uniq is in place.';
  END IF;
END $$;
