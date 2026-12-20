-- How much of a share is already paid, so editing a bill carries the payment over.

-- @requires column bill_split_shares.paid_amount

ALTER TABLE bill_split_shares
  ADD COLUMN IF NOT EXISTS paid_amount DECIMAL(8,2) NOT NULL DEFAULT 0;
