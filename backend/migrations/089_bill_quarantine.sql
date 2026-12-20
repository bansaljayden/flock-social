-- @requires column bill_splits.quarantined
-- Sets aside every old bill that could still hold a copied budget answer.

ALTER TABLE bill_splits ADD COLUMN IF NOT EXISTS quarantined BOOLEAN NOT NULL DEFAULT false;

UPDATE bill_splits b SET quarantined = true
 WHERE b.quarantined = false
   AND (b.created_at IS NULL OR b.created_at < TIMESTAMPTZ '2026-08-27 04:00:00+00')
   AND EXISTS (SELECT 1 FROM flocks f
                WHERE f.id = b.flock_id
                  AND (f.budget_enabled IS NOT FALSE
                       OR EXISTS (SELECT 1 FROM budget_submissions s WHERE s.flock_id = f.id)));
