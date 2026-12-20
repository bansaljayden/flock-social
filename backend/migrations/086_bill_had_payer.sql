-- @requires column bill_splits.had_payer
-- Whether a bill ever had a payer, so one whose payer left is not taken for an estimate.

ALTER TABLE bill_splits ADD COLUMN IF NOT EXISTS had_payer BOOLEAN NOT NULL DEFAULT false;

UPDATE bill_splits b SET had_payer = true
 WHERE b.had_payer = false
   AND (b.paid_by IS NOT NULL
        OR b.tip_percent IS DISTINCT FROM 0
        OR b.split_type IS DISTINCT FROM 'equal'
        OR b.updated_at IS DISTINCT FROM b.created_at
        OR EXISTS (SELECT 1 FROM bill_split_shares s
                    WHERE s.bill_id = b.id
                      AND (s.committed IS NOT TRUE OR COALESCE(s.paid_amount, 0) <> 0)));
