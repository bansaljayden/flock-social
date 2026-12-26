-- @requires table outing_survey
-- @requires column outing_survey.answered_at
-- One row for each account that answered the two-question survey or put it off.

CREATE TABLE IF NOT EXISTS outing_survey (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  before_count SMALLINT CHECK (before_count BETWEEN 0 AND 99),
  last_month_count SMALLINT CHECK (last_month_count BETWEEN 0 AND 99),
  answered_at TIMESTAMPTZ,
  put_off_at TIMESTAMPTZ,
  put_off_times SMALLINT NOT NULL DEFAULT 0,
  CHECK (answered_at IS NULL OR (before_count IS NOT NULL AND last_month_count IS NOT NULL))
);
