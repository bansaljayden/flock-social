-- What only the venue knows about itself, asked when it signs up. Every column is optional, and
-- NULL means not asked or not answered.

-- The room.
ALTER TABLE venue_profiles ADD COLUMN IF NOT EXISTS capacity INTEGER;
ALTER TABLE venue_profiles ADD COLUMN IF NOT EXISTS service_style VARCHAR(24);
ALTER TABLE venue_profiles ADD COLUMN IF NOT EXISTS reservation_policy VARCHAR(24);
ALTER TABLE venue_profiles ADD COLUMN IF NOT EXISTS largest_walkin_group SMALLINT;
ALTER TABLE venue_profiles ADD COLUMN IF NOT EXISTS typical_dwell_minutes SMALLINT;
ALTER TABLE venue_profiles ADD COLUMN IF NOT EXISTS typical_spend_per_person SMALLINT;
ALTER TABLE venue_profiles ADD COLUMN IF NOT EXISTS has_outdoor_seating BOOLEAN;

-- Its clock, as HH:MM text like operating_hours.
ALTER TABLE venue_profiles ADD COLUMN IF NOT EXISTS kitchen_last_order VARCHAR(5);
ALTER TABLE venue_profiles ADD COLUMN IF NOT EXISTS last_call VARCHAR(5);
ALTER TABLE venue_profiles ADD COLUMN IF NOT EXISTS age_policy VARCHAR(24);
ALTER TABLE venue_profiles ADD COLUMN IF NOT EXISTS age_restricted_after VARCHAR(5);

-- Its week, as lowercase weekday names like goals.
ALTER TABLE venue_profiles ADD COLUMN IF NOT EXISTS event_nights TEXT[];
ALTER TABLE venue_profiles ADD COLUMN IF NOT EXISTS event_note VARCHAR(120);
ALTER TABLE venue_profiles ADD COLUMN IF NOT EXISTS owner_busy_nights TEXT[];
ALTER TABLE venue_profiles ADD COLUMN IF NOT EXISTS target_night VARCHAR(12);

-- Its street.
ALTER TABLE venue_profiles ADD COLUMN IF NOT EXISTS anchor_types TEXT[];
ALTER TABLE venue_profiles ADD COLUMN IF NOT EXISTS anchor_note VARCHAR(200);

-- What a stranger would not guess.
ALTER TABLE venue_profiles ADD COLUMN IF NOT EXISTS quirks TEXT;

-- Whether the crowd model has data on it.
ALTER TABLE venue_profiles ADD COLUMN IF NOT EXISTS corpus_status VARCHAR(16);
ALTER TABLE venue_profiles ADD COLUMN IF NOT EXISTS corpus_baseline_rows INTEGER;
ALTER TABLE venue_profiles ADD COLUMN IF NOT EXISTS corpus_checked_at TIMESTAMPTZ;
