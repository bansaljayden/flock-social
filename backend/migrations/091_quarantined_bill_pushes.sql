-- Removes queued notifications that quote a quarantined bill.

DELETE FROM push_outbox o
 WHERE o.data->>'type' IN ('bill_created', 'bill_settled')
   AND EXISTS (SELECT 1 FROM bill_splits b
                WHERE b.quarantined IS TRUE
                  AND b.flock_id = CASE WHEN o.data->>'flockId' ~ '^[0-9]{1,18}$'
                                        THEN (o.data->>'flockId')::bigint END);
