-- NULL, not an empty list, marks an alert from before its recipients were kept.
DO $$
DECLARE
  first_application BOOLEAN;
BEGIN
  SELECT attnotnull INTO first_application
    FROM pg_attribute
   WHERE attrelid = 'emergency_alerts'::regclass
     AND attname = 'flock_recipient_ids'
     AND NOT attisdropped;

  ALTER TABLE emergency_alerts ALTER COLUMN flock_recipient_ids DROP NOT NULL;
  ALTER TABLE emergency_alerts ALTER COLUMN flock_recipient_ids DROP DEFAULT;
  ALTER TABLE emergency_alerts ALTER COLUMN contact_recipients DROP NOT NULL;
  ALTER TABLE emergency_alerts ALTER COLUMN contact_recipients DROP DEFAULT;

  -- The ledger says when 063 ran; rows older than that never had the list.
  IF first_application THEN
    UPDATE emergency_alerts
       SET flock_recipient_ids = NULL, contact_recipients = NULL
     WHERE created_at < (SELECT applied_at FROM schema_migrations WHERE name LIKE '063%' LIMIT 1)
       AND flock_recipient_ids = '{}'
       AND contact_recipients = '[]'::jsonb;
  END IF;
END $$;
