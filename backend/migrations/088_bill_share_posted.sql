-- @requires column bill_split_shares.posted
-- Marks the shares somebody typed into a bill, so a figure copied from a private budget answer is
-- never shown to anyone else.

ALTER TABLE bill_split_shares ADD COLUMN IF NOT EXISTS posted BOOLEAN NOT NULL DEFAULT false;

UPDATE bill_split_shares SET posted = true
 WHERE posted = false AND committed IS NOT TRUE;
