-- @noTransaction
-- Weekly training rows move to the venue's own clock, and hour_axis says which clock a row is on.
-- Committed in batches, so it can stop and carry on.

ALTER TABLE ml_training_data ADD COLUMN IF NOT EXISTS hour_axis VARCHAR(16);

-- The whole block is one statement to the server, longer than the runner's timeout.
SET statement_timeout = 0;

DO $$
DECLARE
  batch   CONSTANT BIGINT := 100000;   -- ids per batch, not rows
  lo      BIGINT;
  hi      BIGINT;
  n       BIGINT;
  moved   BIGINT := 0;
BEGIN
  SELECT MIN(id), MAX(id) INTO lo, hi FROM ml_training_data;

  WHILE lo IS NOT NULL AND lo <= hi LOOP
    UPDATE ml_training_data
       SET hour        = (hour + 6) % 24,
           -- Reads the old hour: 18..23 are the next calendar day's 00:00..05:59.
           day_of_week = CASE WHEN hour >= 18 THEN (day_of_week + 1) % 7 ELSE day_of_week END,
           hour_axis   = 'venue_local'
     WHERE id >= lo AND id < lo + batch
       AND collection_mode = 'weekly'
       AND (hour_axis IS NULL OR hour_axis = 'besttime_index');

    GET DIAGNOSTICS n = ROW_COUNT;
    moved := moved + n;
    -- Allowed in a DO block run outside a transaction. A run that stops carries on from here.
    COMMIT;
    lo := lo + batch;
  END LOOP;

  RAISE NOTICE '023: moved % weekly rows onto the venue-local hour axis', moved;
END $$;

-- The two clocks a row can name.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'ml_training_data_hour_axis_check'
      AND conrelid = 'ml_training_data'::regclass
  ) THEN
    ALTER TABLE ml_training_data
      ADD CONSTRAINT ml_training_data_hour_axis_check
      CHECK (hour_axis IS NULL OR hour_axis IN ('venue_local', 'besttime_index')) NOT VALID;
  END IF;
END $$;

ALTER TABLE ml_training_data VALIDATE CONSTRAINT ml_training_data_hour_axis_check;

-- A weekly row must say which clock it is on.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'ml_training_data_weekly_axis_declared'
      AND conrelid = 'ml_training_data'::regclass
  ) THEN
    ALTER TABLE ml_training_data
      ADD CONSTRAINT ml_training_data_weekly_axis_declared
      CHECK (collection_mode <> 'weekly' OR hour_axis IS NOT NULL) NOT VALID;
  END IF;
END $$;

ALTER TABLE ml_training_data VALIDATE CONSTRAINT ml_training_data_weekly_axis_declared;

-- The stored baselines are a copy of the old hours, so rebuild them with the statements
-- buildBaselines.js runs.

DELETE FROM ml_venue_baselines b
WHERE b.source = 'collected'
  AND NOT EXISTS (
    SELECT 1
    FROM ml_training_data t
    JOIN ml_venues v ON t.venue_id = v.id
    WHERE v.google_place_id = b.google_place_id
      AND t.day_of_week = b.day_of_week
      AND t.hour = b.hour
      AND t.collection_mode = 'weekly'
      AND t.hour_axis = 'venue_local'
      AND t.busyness_pct IS NOT NULL
  );

INSERT INTO ml_venue_baselines (google_place_id, day_of_week, hour, baseline, source, updated_at)
SELECT
  v.google_place_id,
  t.day_of_week,
  t.hour,
  ROUND(AVG(t.busyness_pct))::smallint,
  'collected',
  NOW()
FROM ml_training_data t
JOIN ml_venues v ON t.venue_id = v.id
WHERE t.collection_mode = 'weekly'
  AND t.hour_axis = 'venue_local'
  AND t.busyness_pct IS NOT NULL
GROUP BY v.google_place_id, t.day_of_week, t.hour
ON CONFLICT (google_place_id, day_of_week, hour)
DO UPDATE SET
  baseline = EXCLUDED.baseline,
  updated_at = NOW()
WHERE ml_venue_baselines.baseline IS DISTINCT FROM EXCLUDED.baseline;

-- Back to the runner's own timeout.
SET statement_timeout = 300000;
