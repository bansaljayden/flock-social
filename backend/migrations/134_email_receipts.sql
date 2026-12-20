-- Receipts forwarded to the money page, and what each one changed there.
-- @requires table email_receipts
-- @requires column email_receipts.message_id

CREATE TABLE IF NOT EXISTS email_receipts (
  id               SERIAL PRIMARY KEY,
  message_id       VARCHAR(300) NOT NULL,
  line_no          SMALLINT     NOT NULL DEFAULT 0,
  resend_email_id  VARCHAR(80)  NOT NULL,
  sender           VARCHAR(200) NOT NULL,
  subject          VARCHAR(200),
  vendor           VARCHAR(80),
  product          VARCHAR(120),
  amount_cents     INTEGER,
  currency         VARCHAR(3),
  paid_on          DATE,
  period_start     DATE,
  period_end       DATE,
  cadence          VARCHAR(10),
  reference        VARCHAR(80),
  status           VARCHAR(12)  NOT NULL,
  reconciled_line  VARCHAR(40),
  expense_id       INTEGER REFERENCES business_expenses(id) ON DELETE SET NULL,
  previous_cents   INTEGER,
  previous_on      DATE,
  reason           VARCHAR(300),
  received_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  resolved_at      TIMESTAMPTZ
);

DO $$ BEGIN
  ALTER TABLE email_receipts ADD CONSTRAINT email_receipts_status_check
    CHECK (status IN ('applied', 'added', 'already', 'older', 'new', 'confirmed', 'dismissed', 'to_check', 'checked'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE email_receipts ADD CONSTRAINT email_receipts_cadence_check
    CHECK (cadence IS NULL OR cadence IN ('monthly', 'quarterly', 'yearly', 'usage', 'one_time'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- The expense list's own ceiling (080).
DO $$ BEGIN
  ALTER TABLE email_receipts ADD CONSTRAINT email_receipts_amount_check
    CHECK (amount_cents IS NULL OR (amount_cents >= 0 AND amount_cents <= 1000000000));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE email_receipts ADD CONSTRAINT email_receipts_currency_check
    CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- A receipt forwarded or delivered twice is stored once.
CREATE UNIQUE INDEX IF NOT EXISTS email_receipts_message_line_key ON email_receipts (message_id, line_no);
CREATE INDEX IF NOT EXISTS idx_email_receipts_resend_id ON email_receipts (resend_email_id);
CREATE INDEX IF NOT EXISTS idx_email_receipts_received ON email_receipts (received_at DESC);
