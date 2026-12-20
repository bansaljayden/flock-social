-- The company's recurring bills.
-- @requires table business_expenses
-- @requires column business_expenses.replaces_line

CREATE TABLE IF NOT EXISTS business_expenses (
  id               SERIAL PRIMARY KEY,
  vendor           VARCHAR(80)  NOT NULL,
  product          VARCHAR(120),
  category         VARCHAR(60),
  kind             VARCHAR(20)  NOT NULL DEFAULT 'other',
  amount_cents     INTEGER      NOT NULL,
  currency         VARCHAR(3)   NOT NULL DEFAULT 'USD',
  cadence          VARCHAR(10)  NOT NULL,
  last_charged_on  DATE,
  renews_on        DATE,
  active           BOOLEAN      NOT NULL DEFAULT true,
  verified         BOOLEAN      NOT NULL DEFAULT false,
  note             TEXT,
  replaces_line    VARCHAR(40),
  created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_by       INTEGER REFERENCES users(id) ON DELETE SET NULL
);

DO $$ BEGIN
  ALTER TABLE business_expenses ADD CONSTRAINT business_expenses_kind_check
    CHECK (kind IN ('infrastructure', 'tooling', 'legal', 'other'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE business_expenses ADD CONSTRAINT business_expenses_cadence_check
    CHECK (cadence IN ('monthly', 'yearly', 'usage', 'one_time'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Refuses a mistyped amount: no bill here comes near ten million dollars.
DO $$ BEGIN
  ALTER TABLE business_expenses ADD CONSTRAINT business_expenses_amount_check
    CHECK (amount_cents >= 0 AND amount_cents <= 1000000000);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE business_expenses ADD CONSTRAINT business_expenses_currency_check
    CHECK (currency ~ '^[A-Z]{3}$');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE business_expenses ADD CONSTRAINT business_expenses_vendor_check
    CHECK (length(btrim(vendor)) > 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Read every time the money page opens.
CREATE INDEX IF NOT EXISTS idx_business_expenses_active ON business_expenses (active, kind);

-- The same vendor, product and cadence is the same bill, so an import updates it.
CREATE UNIQUE INDEX IF NOT EXISTS business_expenses_bill_key
  ON business_expenses (lower(vendor), lower(COALESCE(product, '')), cadence);
