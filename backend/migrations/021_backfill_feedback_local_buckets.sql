-- Feedback rows were bucketed by the server's clock: recompute the day and hour on the venue's
-- own.

WITH usable_tz AS MATERIALIZED (
  -- The only timezone names the UPDATE may use: exact matches in pg_timezone_names.
  SELECT mv.google_place_id, mv.timezone
  FROM ml_venues mv
  JOIN pg_timezone_names tz ON tz.name = mv.timezone
)
UPDATE venue_feedback vf
SET day_of_week = EXTRACT(DOW  FROM (vf.created_at AT TIME ZONE u.timezone))::smallint,
    hour        = EXTRACT(HOUR FROM (vf.created_at AT TIME ZONE u.timezone))::smallint
FROM usable_tz u
WHERE u.google_place_id = vf.venue_place_id
  AND vf.created_at IS NOT NULL
  AND (
        vf.day_of_week <> EXTRACT(DOW  FROM (vf.created_at AT TIME ZONE u.timezone))::smallint
     OR vf.hour        <> EXTRACT(HOUR FROM (vf.created_at AT TIME ZONE u.timezone))::smallint
  );
