'use strict';
// The routes read the flag and nothing else: a bill whose flag is not true is an ordinary
// bill.

const LEGACY_BILL_OUTSIDE_QUARANTINE = `b.quarantined = false
   AND (b.created_at IS NULL OR b.created_at < TIMESTAMPTZ '2026-08-27 04:00:00+00')
   AND EXISTS (SELECT 1 FROM flocks f
                WHERE f.id = b.flock_id
                  AND (f.budget_enabled IS NOT FALSE
                       OR EXISTS (SELECT 1 FROM budget_submissions s WHERE s.flock_id = f.id)))`;

// Run by db/migrate.js on every boot.
const REQUARANTINE_SQL = `UPDATE bill_splits b SET quarantined = true
 WHERE ${LEGACY_BILL_OUTSIDE_QUARANTINE}`;

// Read by scripts/verify-backup.js: how many such bills are still out.
const COUNT_OUTSIDE_QUARANTINE_SQL = `SELECT COUNT(*)::bigint AS n FROM bill_splits b
 WHERE ${LEGACY_BILL_OUTSIDE_QUARANTINE}`;

// Two pushes name a bill's figure in their body (routes/billing.js): bill_created, "You
// owe {payer} $X", and bill_settled, "{name} says they paid you $X".
const BILL_PUSH_TYPES = Object.freeze(['bill_created', 'bill_settled']);

const QUEUED_PUSH_FOR_QUARANTINED_BILL = `o.data->>'type' IN ('bill_created', 'bill_settled')
   AND EXISTS (SELECT 1 FROM bill_splits b
                WHERE b.quarantined IS TRUE
                  AND b.flock_id = CASE WHEN o.data->>'flockId' ~ '^[0-9]{1,18}$'
                                        THEN (o.data->>'flockId')::bigint END)`;

// Run by db/migrate.js on every boot, after REQUARANTINE_SQL, so a bill that
// boot put back in quarantine loses its queued pushes in the same boot.
const PURGE_QUEUED_BILL_PUSHES_SQL = `DELETE FROM push_outbox o
 WHERE ${QUEUED_PUSH_FOR_QUARANTINED_BILL}`;

// Read by scripts/verify-backup.js: how many are still waiting.
const COUNT_QUEUED_BILL_PUSHES_SQL = `SELECT COUNT(*)::bigint AS n FROM push_outbox o
 WHERE ${QUEUED_PUSH_FOR_QUARANTINED_BILL}`;

module.exports = {
  LEGACY_BILL_OUTSIDE_QUARANTINE,
  REQUARANTINE_SQL,
  COUNT_OUTSIDE_QUARANTINE_SQL,
  BILL_PUSH_TYPES,
  QUEUED_PUSH_FOR_QUARANTINED_BILL,
  PURGE_QUEUED_BILL_PUSHES_SQL,
  COUNT_QUEUED_BILL_PUSHES_SQL,
};
