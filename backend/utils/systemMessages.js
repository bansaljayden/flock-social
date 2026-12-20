/** The plan's own events, written into the stream. */

const pool = require('../config/database');

/** The closed set of events the stream records. */
const SYSTEM_KINDS = Object.freeze({
  VENUE_SET: 'venue_set',
});

/** Write one system row and return it, or null. */
async function writeSystemMessage(flockId, actorId, kind, value) {
  const text = typeof value === 'string' ? value.trim() : '';
  // A row with nothing in it would draw an empty grey line the reader has to interpret,
  // and message_text is NOT NULL besides.
  if (!text) return null;
  if (!Object.values(SYSTEM_KINDS).includes(kind)) return null;

  try {
    const result = await pool.query(
      `INSERT INTO messages (flock_id, sender_id, message_text, message_type, system_kind)
       VALUES ($1, $2, $3, 'system', $4)
       RETURNING *`,
      [flockId, actorId, text, kind]
    );
    return result.rows[0] || null;
  } catch (err) {
    console.error('writeSystemMessage error:', err.message);
    return null;
  }
}

module.exports = { SYSTEM_KINDS, writeSystemMessage };
