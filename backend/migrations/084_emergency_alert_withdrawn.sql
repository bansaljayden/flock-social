-- When the person who sent an SOS said they are OK.
ALTER TABLE emergency_alerts ADD COLUMN IF NOT EXISTS withdrawn_at TIMESTAMP;
