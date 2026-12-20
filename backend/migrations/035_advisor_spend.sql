-- The advisor's tokens per day for the whole app, kept across restarts.

CREATE TABLE IF NOT EXISTS advisor_spend (
  day    date   PRIMARY KEY,
  tokens bigint NOT NULL DEFAULT 0
);
