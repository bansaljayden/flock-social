-- @requires table content_report_evidence
-- @requires column content_report_evidence.venue_data
-- A copy of reported plan content, kept if the plan is deleted.

CREATE TABLE IF NOT EXISTS content_report_evidence (
  id SERIAL PRIMARY KEY,
  content_type VARCHAR(20) NOT NULL,
  content_id INTEGER NOT NULL,
  flock_id INTEGER,
  message_text TEXT,
  venue_data JSONB,
  image_url TEXT,
  name VARCHAR(60),
  author_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ,
  is_hidden BOOLEAN NOT NULL DEFAULT false,
  preserved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (content_type, content_id)
);

CREATE INDEX IF NOT EXISTS idx_content_report_evidence_author
  ON content_report_evidence (author_id);
