-- What a realtime label is: a live reading, or the provider's own forecast stored in its place.
-- Rows from before this column stay NULL, because nothing about them can tell the two apart.

ALTER TABLE ml_training_data ADD COLUMN IF NOT EXISTS label_source VARCHAR(10);

ALTER TABLE ml_training_data ADD COLUMN IF NOT EXISTS vendor_forecast_pct SMALLINT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'ml_training_data_label_provenance_valid'
       AND conrelid = 'ml_training_data'::regclass
  ) THEN
    ALTER TABLE ml_training_data
      ADD CONSTRAINT ml_training_data_label_provenance_valid
      CHECK (
        (label_source IS NULL OR label_source IN ('live', 'forecast'))
        AND (vendor_forecast_pct IS NULL OR vendor_forecast_pct BETWEEN 0 AND 100)
      ) NOT VALID;
  END IF;
END $$;

COMMENT ON COLUMN ml_training_data.label_source IS
  'realtime rows only: ''live'' = BestTime reported live foot traffic for that moment, '
  '''forecast'' = the vendor''s own prediction was stored instead. NULL means the row '
  'predates the column (all 457,402 rows collected 2026-03-10..2026-05-18) and the '
  'distinction is NOT recoverable — see migration 025. Weekly rows are named by '
  'collection_mode and leave this NULL.';

COMMENT ON COLUMN ml_training_data.vendor_forecast_pct IS
  'realtime rows only: BestTime''s forecast for the same moment, recorded whatever '
  'label_source says. Equals busyness_pct by construction when label_source = ''forecast''; '
  'is the counterfactual when it is ''live''. NULL on every row collected before 2026-08-15.';
