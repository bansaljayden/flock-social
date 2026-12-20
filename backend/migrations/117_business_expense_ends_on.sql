-- A bill that ends instead of renewing.
-- @requires column business_expenses.ends_on

ALTER TABLE business_expenses ADD COLUMN IF NOT EXISTS ends_on DATE;

DO $$ BEGIN
  ALTER TABLE business_expenses ADD CONSTRAINT business_expenses_ends_on_check
    CHECK (ends_on IS NULL OR cadence <> 'one_time');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
