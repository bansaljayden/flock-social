-- Every crowd score the server published, so feedback is compared with what was really shown.

CREATE TABLE IF NOT EXISTS served_predictions (
  id BIGSERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  venue_place_id VARCHAR(255) NOT NULL,
  score SMALLINT NOT NULL CHECK (score BETWEEN 0 AND 100),
  prediction_method TEXT,
  model_version TEXT,
  served_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Feedback joins the newest serve for one person and venue.
CREATE INDEX IF NOT EXISTS idx_served_predictions_user_venue_at
  ON served_predictions (user_id, venue_place_id, served_at DESC);

-- For the prune.
CREATE INDEX IF NOT EXISTS idx_served_predictions_served_at
  ON served_predictions (served_at);

-- Where the predicted score on a feedback row came from: this table ('server'), or the app's own
-- claim ('client').
-- @requires table served_predictions
-- @requires column venue_feedback.predicted_score_source
-- @requires column venue_feedback.client_predicted_score
-- @requires column venue_feedback.served_prediction_id

DO $$ BEGIN
  ALTER TABLE venue_feedback ADD COLUMN IF NOT EXISTS predicted_score_source VARCHAR(10)
    CHECK (predicted_score_source IN ('server', 'client'));
EXCEPTION WHEN duplicate_column OR duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE venue_feedback ADD COLUMN IF NOT EXISTS client_predicted_score SMALLINT
    CHECK (client_predicted_score BETWEEN 0 AND 100);
EXCEPTION WHEN duplicate_column OR duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE venue_feedback ADD COLUMN IF NOT EXISTS served_prediction_id BIGINT;
EXCEPTION WHEN duplicate_column OR duplicate_object THEN NULL; END $$;
