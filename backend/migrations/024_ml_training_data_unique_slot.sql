-- @noTransaction
-- One row per venue, day and hour in ml_training_data, kept by a unique index. Of several, the
-- corrected clock wins, then the newest collection, then the newest provider analysis; a row is
-- kept whole and never averaged (mlCorpusDedupe.test.js pins the order). A missing month or season
-- is filled in from the time the row was collected.

-- First, so a retry after a failed build starts clean.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_index i ON i.indexrelid = c.oid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE NOT i.indisvalid
      AND n.nspname = 'public'
      AND c.relname = ANY (ARRAY[
        'ml_training_data_weekly_slot_uniq',
        'ml_training_data_realtime_slot_uniq'
      ])
  LOOP
    EXECUTE format('DROP INDEX IF EXISTS public.%I', r.relname);
  END LOOP;
END $$;

-- The whole block is one statement to the server, longer than the runner's timeout.
SET statement_timeout = 0;

DO $$
DECLARE
  batch     CONSTANT BIGINT := 250;   -- venue_ids per batch, not rows
  lo        BIGINT;                   -- BIGINT like 023's loop, so `lo + batch`
  hi        BIGINT;                   -- cannot overflow a high SERIAL
  n         BIGINT;
  collapsed BIGINT := 0;
  stamped   BIGINT := 0;
BEGIN
  SELECT MIN(venue_id), MAX(venue_id) INTO lo, hi FROM ml_training_data;

  WHILE lo IS NOT NULL AND lo <= hi LOOP
    -- Weekly: one row per venue, day and hour.
    DELETE FROM ml_training_data t
     USING (
       SELECT id FROM (
         SELECT id,
                ROW_NUMBER() OVER (
                  PARTITION BY venue_id, day_of_week, hour
                  ORDER BY (hour_axis = 'venue_local') DESC NULLS LAST,
                           collected_at   DESC NULLS LAST,
                           besttime_epoch DESC NULLS LAST,
                           id             DESC
                ) AS rn
           FROM ml_training_data
          WHERE venue_id >= lo AND venue_id < lo + batch
            AND collection_mode = 'weekly'
       ) ranked
       WHERE ranked.rn > 1
     ) dupe
     WHERE t.id = dupe.id;
    GET DIAGNOSTICS n = ROW_COUNT;
    collapsed := collapsed + n;

    -- Realtime: one row per venue, day, hour and date. Rows with no date cannot be told apart, so
    -- they stay.
    DELETE FROM ml_training_data t
     USING (
       SELECT id FROM (
         SELECT id,
                ROW_NUMBER() OVER (
                  PARTITION BY venue_id, day_of_week, hour, observed_date
                  ORDER BY collected_at   DESC NULLS LAST,
                           besttime_epoch DESC NULLS LAST,
                           id             DESC
                ) AS rn
           FROM ml_training_data
          WHERE venue_id >= lo AND venue_id < lo + batch
            AND collection_mode = 'realtime'
            AND observed_date IS NOT NULL
       ) ranked
       WHERE ranked.rn > 1
     ) dupe
     WHERE t.id = dupe.id;
    GET DIAGNOSTICS n = ROW_COUNT;
    collapsed := collapsed + n;

    -- The season follows the month the row ends up with, so the two never disagree.
    UPDATE ml_training_data
       SET month  = COALESCE(NULLIF(month, 0),
                      EXTRACT(MONTH FROM collected_at AT TIME ZONE 'UTC')::smallint),
           season = COALESCE(NULLIF(season, ''),
                      CASE
                        WHEN COALESCE(NULLIF(month, 0), EXTRACT(MONTH FROM collected_at AT TIME ZONE 'UTC')::smallint) BETWEEN 3 AND 5  THEN 'spring'
                        WHEN COALESCE(NULLIF(month, 0), EXTRACT(MONTH FROM collected_at AT TIME ZONE 'UTC')::smallint) BETWEEN 6 AND 8  THEN 'summer'
                        WHEN COALESCE(NULLIF(month, 0), EXTRACT(MONTH FROM collected_at AT TIME ZONE 'UTC')::smallint) BETWEEN 9 AND 11 THEN 'fall'
                        ELSE 'winter'
                      END)
     WHERE venue_id >= lo AND venue_id < lo + batch
       AND (month IS NULL OR month = 0 OR season IS NULL OR season = '')
       AND collected_at IS NOT NULL;
    GET DIAGNOSTICS n = ROW_COUNT;
    stamped := stamped + n;

    -- Allowed in a DO block run outside a transaction. A run that stops carries on from here.
    COMMIT;
    lo := lo + batch;
  END LOOP;

  RAISE NOTICE '024: collapsed % duplicate rows; stamped month/season on % rows', collapsed, stamped;
END $$;

-- From here the database refuses a duplicate.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS ml_training_data_weekly_slot_uniq
  ON ml_training_data (venue_id, day_of_week, hour)
  WHERE collection_mode = 'weekly' AND hour_axis = 'venue_local';

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS ml_training_data_realtime_slot_uniq
  ON ml_training_data (venue_id, day_of_week, hour, observed_date)
  WHERE collection_mode = 'realtime' AND observed_date IS NOT NULL;

-- Back to the runner's own timeout.
SET statement_timeout = 300000;
