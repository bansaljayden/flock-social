-- Free-text questions have a daily meter of their own.

ALTER TABLE advisor_venue_spend
  ADD COLUMN IF NOT EXISTS questions integer NOT NULL DEFAULT 0;
