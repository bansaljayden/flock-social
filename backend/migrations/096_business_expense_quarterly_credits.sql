-- Quarterly bills and credits on the expense list.
-- @requires column business_expenses.is_credit

ALTER TABLE business_expenses ADD COLUMN IF NOT EXISTS is_credit BOOLEAN NOT NULL DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'business_expenses'::regclass
       AND conname = 'business_expenses_cadence_check'
       AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%''quarterly''%'
  ) THEN
    ALTER TABLE business_expenses DROP CONSTRAINT IF EXISTS business_expenses_cadence_check;
    ALTER TABLE business_expenses ADD CONSTRAINT business_expenses_cadence_check
      CHECK (cadence IN ('monthly', 'quarterly', 'yearly', 'usage', 'one_time'));
  END IF;
END $$;

DO $$ BEGIN
  ALTER TABLE business_expenses ADD CONSTRAINT business_expenses_credit_line_check
    CHECK (NOT is_credit OR replaces_line IS NULL);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
     WHERE i.indrelid = 'business_expenses'::regclass
       AND c.relname = 'business_expenses_bill_key'
       AND i.indisunique
       AND pg_get_indexdef(i.indexrelid) LIKE '%is_credit%'
  ) THEN
    DROP INDEX IF EXISTS business_expenses_bill_key;
    CREATE UNIQUE INDEX business_expenses_bill_key
      ON business_expenses (lower(vendor), lower(COALESCE(product, '')), cadence, is_credit);
  END IF;
END $$;
