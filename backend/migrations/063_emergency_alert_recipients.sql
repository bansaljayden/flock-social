-- Who an SOS reached, kept on the alert so the all-clear goes to the same people.
ALTER TABLE emergency_alerts ADD COLUMN IF NOT EXISTS flock_recipient_ids INTEGER[] NOT NULL DEFAULT '{}';
ALTER TABLE emergency_alerts ADD COLUMN IF NOT EXISTS contact_recipients JSONB NOT NULL DEFAULT '[]'::jsonb;
