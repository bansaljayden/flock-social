-- @noTransaction
-- One row per sensor reading: a device and a time.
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
      AND c.relname = 'venue_sensor_data_reading_key'
  LOOP
    EXECUTE format('DROP INDEX IF EXISTS public.%I', r.relname);
  END LOOP;
END $$;

DELETE FROM venue_sensor_data v
 WHERE EXISTS (
   SELECT 1
     FROM venue_sensor_data k
    WHERE k.sensor_device_id = v.sensor_device_id
      AND k.recorded_at = v.recorded_at
      AND k.id < v.id
 );

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS venue_sensor_data_reading_key
  ON venue_sensor_data (sensor_device_id, recorded_at);
