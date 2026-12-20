-- Research data, apart from every production table: the open counts of the replication study.
-- @requires table research_external_sources
-- @requires table research_external_counts
-- @requires column research_external_counts.is_suppressed
-- @requires table research_owl_counts
-- @requires table research_results

CREATE TABLE IF NOT EXISTS research_external_sources (
  source          TEXT PRIMARY KEY,
  title           TEXT NOT NULL,
  publisher       TEXT NOT NULL,
  city            TEXT NOT NULL,
  country         TEXT NOT NULL,
  kind            TEXT NOT NULL,
  licence         TEXT NOT NULL,
  licence_url     TEXT,
  licence_terms   TEXT,
  attribution     TEXT NOT NULL,
  source_urls     JSONB NOT NULL DEFAULT '[]'::jsonb,
  downloaded_on   DATE NOT NULL,
  training_start  DATE,
  training_end    DATE,
  scoring_start   DATE,
  scoring_end     DATE,
  notes           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS research_external_counts (
  source         TEXT NOT NULL REFERENCES research_external_sources (source),
  site_id        TEXT NOT NULL,
  site_name      TEXT NOT NULL,
  ts_local       TIMESTAMP NOT NULL,
  count          NUMERIC,
  is_suppressed  BOOLEAN NOT NULL DEFAULT FALSE,
  loaded_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT research_external_counts_pkey PRIMARY KEY (source, site_id, ts_local),
  CONSTRAINT research_external_counts_count_nonneg CHECK (count IS NULL OR count >= 0),
  CONSTRAINT research_external_counts_suppressed_null CHECK (NOT is_suppressed OR count IS NULL)
);

CREATE INDEX IF NOT EXISTS idx_research_external_counts_source_ts
  ON research_external_counts (source, ts_local);

-- One row per frame of a thermal test set, with the count made for it.
CREATE TABLE IF NOT EXISTS research_owl_counts (
  set_name        TEXT NOT NULL,
  frame_id        TEXT NOT NULL,
  count_final     INTEGER,
  count_pass1     INTEGER,
  count_pass2     INTEGER,
  count_pass3     INTEGER,
  resolution      TEXT,
  owl_count       INTEGER,
  rule_count      INTEGER,
  original_label  INTEGER,
  loaded_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT research_owl_counts_pkey PRIMARY KEY (set_name, frame_id)
);

-- The papers' headline numbers, and the file each comes from.
CREATE TABLE IF NOT EXISTS research_results (
  study        TEXT NOT NULL,
  key          TEXT NOT NULL,
  value        DOUBLE PRECISION,
  lo           DOUBLE PRECISION,
  hi           DOUBLE PRECISION,
  unit         TEXT,
  population   TEXT,
  source_file  TEXT,
  computed_on  DATE,
  loaded_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT research_results_pkey PRIMARY KEY (study, key)
);
