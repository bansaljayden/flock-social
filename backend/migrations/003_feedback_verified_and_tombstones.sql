-- Feedback counts toward live calibration and training only when the reporter was provably there.
ALTER TABLE venue_feedback ADD COLUMN IF NOT EXISTS verified BOOLEAN DEFAULT false;

-- Reports and the moderation log outlive the accounts they name, so these columns may be NULL.
DO $$ BEGIN
  ALTER TABLE content_reports ALTER COLUMN reporter_id DROP NOT NULL;
EXCEPTION WHEN others THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE content_reports ALTER COLUMN reported_user_id DROP NOT NULL;
EXCEPTION WHEN others THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE moderation_actions ALTER COLUMN target_user_id DROP NOT NULL;
EXCEPTION WHEN others THEN NULL; END $$;

-- Tables the route modules used to create for themselves at startup.
CREATE TABLE IF NOT EXISTS friendships (
  id SERIAL PRIMARY KEY,
  requester_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  addressee_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  status VARCHAR(20) DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined')),
  created_at TIMESTAMP DEFAULT NOW(),
  UNIQUE(requester_id, addressee_id)
);

CREATE TABLE IF NOT EXISTS user_settings (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  settings JSONB NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS availability_pulses (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  status VARCHAR(10) NOT NULL CHECK (status IN ('down', 'maybe', 'not')),
  note TEXT,
  set_at TIMESTAMPTZ DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_availability_expires ON availability_pulses(expires_at);

CREATE TABLE IF NOT EXISTS calendar_events (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title VARCHAR(120) NOT NULL,
  venue VARCHAR(200),
  event_date DATE NOT NULL,
  time_label VARCHAR(20),
  color VARCHAR(30),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_calendar_events_user_date ON calendar_events(user_id, event_date);

CREATE TABLE IF NOT EXISTS waitlist (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) NOT NULL UNIQUE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Reviews are public, so a moderator can hide one.
ALTER TABLE venue_reviews ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN DEFAULT false;

-- Reviews and promotions can be reported too.
DO $$ BEGIN
  ALTER TABLE content_reports DROP CONSTRAINT IF EXISTS content_reports_content_type_check;
  ALTER TABLE content_reports ADD CONSTRAINT content_reports_content_type_check
    CHECK (content_type IN ('flock_message','dm','profile','story','venue_review','venue_promotion'));
EXCEPTION WHEN others THEN NULL; END $$;

ALTER TABLE venue_promotions ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN DEFAULT false;
