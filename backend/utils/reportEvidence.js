// messages and guest_rsvps cascade away with their flock, so a plan delete used
// to take reported content with it and leave the report pointing at nothing.

const pool = require('../config/database');

// routes/admin.js reads this list to decide where to look when the live row is missing.
const PRESERVED_CONTENT_TYPES = Object.freeze(['flock_message', 'guest_rsvp']);

const OPEN_REPORT = (type, alias) => `EXISTS (SELECT 1 FROM content_reports r
                WHERE r.content_type = '${type}' AND r.content_id = ${alias}.id
                  AND r.status IN ('open', 'under_review'))`;

// `flocks` is a SQL predicate on the plan id column it is handed (`m.flock_id` or
// `g.flock_id`), `when` an optional extra condition.
function reportedPlanContentInsert(flocks, when = null) {
  const extra = when ? `\n   AND (${when})` : '';
  return `INSERT INTO content_report_evidence
       (content_type, content_id, flock_id, message_text, venue_data, image_url,
        name, author_id, created_at, is_hidden)
SELECT 'flock_message', m.id, m.flock_id, m.message_text, m.venue_data, m.image_url,
       NULL, m.sender_id, m.created_at, COALESCE(m.is_hidden, false)
  FROM messages m
 WHERE ${flocks('m.flock_id')}
   AND ${OPEN_REPORT('flock_message', 'm')}${extra}
UNION ALL
SELECT 'guest_rsvp', g.id, g.flock_id, NULL, NULL, NULL,
       g.name, NULL, g.created_at, COALESCE(g.is_hidden, false)
  FROM guest_rsvps g
 WHERE ${flocks('g.flock_id')}
   AND ${OPEN_REPORT('guest_rsvp', 'g')}${extra}
ON CONFLICT (content_type, content_id) DO NOTHING`;
}

// One plan, $1 its id.
const PRESERVE_REPORTED_PLAN_CONTENT_SQL = reportedPlanContentInsert((col) => `${col} = $1`);

// Every plan account $1 still hosts, which is every plan its deletion is about
// to cascade: the ones handed on to another member no longer name it.
const PRESERVE_REPORTED_HOSTED_CONTENT_SQL = reportedPlanContentInsert(
  (col) => `${col} IN (SELECT id FROM flocks WHERE creator_id = $1)`
);

// The copy is the message or guest name its plan's delete would otherwise have
// taken, kept only so the report naming it can be judged. Once every report
// naming it is closed, that purpose is over, and a guest's copy has no account
// behind it whose deletion would ever take it (author_id is NULL), so without
// this the name was kept for good.
const EVIDENCE_RETENTION_DAYS = 7;
const EVIDENCE_PURGE_BATCH = 500;
const EVIDENCE_PURGE_INTERVAL_MS = 60 * 60 * 1000;

// $1 the period in days, $2 the batch size. SKIP LOCKED, so a copy a plan
// delete is still writing is left for the next pass rather than waited on.
const PURGE_CLOSED_REPORT_EVIDENCE_SQL = `DELETE FROM content_report_evidence
 WHERE id IN (
   SELECT e.id FROM content_report_evidence e
    WHERE NOT EXISTS (
      SELECT 1 FROM content_reports r
       WHERE r.content_type = e.content_type AND r.content_id = e.content_id
         AND (r.status IN ('open', 'under_review')
              OR r.resolved_at > NOW() - ($1::int * INTERVAL '1 day'))
    )
    ORDER BY e.preserved_at
    LIMIT $2::int
    FOR UPDATE SKIP LOCKED
 )`;

// Resolves to the number of copies deleted. In batches, so a first run over a
// backlog is a few short statements rather than one long one.
async function purgeClosedReportEvidence(batch = EVIDENCE_PURGE_BATCH, db = pool) {
  let total = 0;
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const result = await db.query(PURGE_CLOSED_REPORT_EVIDENCE_SQL, [EVIDENCE_RETENTION_DAYS, batch]);
    const n = result.rowCount || 0;
    total += n;
    if (n < batch) return total;
  }
}

module.exports = {
  PRESERVED_CONTENT_TYPES,
  PRESERVE_REPORTED_PLAN_CONTENT_SQL,
  PRESERVE_REPORTED_HOSTED_CONTENT_SQL,
  reportedPlanContentInsert,
  EVIDENCE_RETENTION_DAYS,
  EVIDENCE_PURGE_BATCH,
  EVIDENCE_PURGE_INTERVAL_MS,
  PURGE_CLOSED_REPORT_EVIDENCE_SQL,
  purgeClosedReportEvidence,
};
