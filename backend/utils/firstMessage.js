// THE FIRST MESSAGE TO SOMEBODY WHO IS NOT A FRIEND GOES WITH THE FRIEND
// REQUEST (migration 142).
//
// It sits on the request, not in direct_messages, because one stored direct
// message is a relationship: it would open the thread, its votes, its pin and
// live location to a person nobody has said yes to. An accept moves it into
// the conversation; a decline, a cancel or a block leaves it undelivered.
//
// ONE PER REQUEST, AND TEXT ONLY. A second message waits for the answer, so a
// request can never become a thread somebody is written to in without having
// agreed to one, and a photo from a stranger is not something to show beside
// an Accept button.
const pool = require('../config/database');
const { invalidateDmRelationshipCache } = require('./relationships');

const FIRST_MESSAGE_MAX = 1000;
const FIRST_MESSAGE_TOO_LONG = `A first message can be up to ${FIRST_MESSAGE_MAX} characters.`;

/**
 * Put a message on the caller's own outstanding request.
 *
 *   'held'     it is on the request. `fresh` when this call put it there, and
 *              `shown` when the request is one the other person can see.
 *   'already'  the request carries an earlier message; this one is not kept.
 *   'none'     there is no outstanding request of the caller's (they said yes,
 *              or it was cancelled, while this was on its way).
 *
 * A DECLINED ROW IS WRITTEN LIKE A PENDING ONE. Its requester is told it is
 * pending everywhere else (maskedStatus in routes/friends.js), and a different
 * answer here would tell them it was declined. Nobody sees the text: the other
 * person's list holds pending rows only.
 */
async function holdFirstMessage(requesterId, addresseeId, text, clientId) {
  const put = await pool.query(
    `UPDATE friendships SET first_message = $3, first_message_client_id = $4, first_message_at = NOW()
      WHERE requester_id = $1 AND addressee_id = $2
        AND status IN ('pending', 'declined') AND first_message IS NULL
      RETURNING status`,
    [requesterId, addresseeId, text, clientId]
  );
  if (put.rows.length > 0) return { state: 'held', fresh: true, shown: put.rows[0].status === 'pending' };
  const has = await pool.query(
    `SELECT first_message_client_id FROM friendships
      WHERE requester_id = $1 AND addressee_id = $2
        AND status IN ('pending', 'declined') AND first_message IS NOT NULL`,
    [requesterId, addresseeId]
  );
  if (has.rows.length === 0) return { state: 'none' };
  // The same send again (its answer was lost, so the app asked twice).
  const same = !!clientId && has.rows[0].first_message_client_id === clientId;
  return { state: same ? 'held' : 'already', fresh: false };
}

// Move whatever the accepted request was carrying into the conversation. One
// statement, so the message is never in both places or in neither, and FOR
// UPDATE makes a second accept that raced this one find nothing left to move.
// It keeps the time it was written: "tonight?" from yesterday must not read as
// today. The client id goes with it, so the sender's bubble settles on the row
// and a repeat of the same send is recognised (migration 141).
const DELIVER_SQL = `
  WITH held AS (
    SELECT id, requester_id, addressee_id, first_message, first_message_client_id, first_message_at
      FROM friendships
     WHERE ((requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1))
       AND status = 'accepted' AND first_message IS NOT NULL
       FOR UPDATE
  ), cleared AS (
    UPDATE friendships f
       SET first_message = NULL, first_message_client_id = NULL, first_message_at = NULL
      FROM held WHERE f.id = held.id
  )
  INSERT INTO direct_messages (sender_id, receiver_id, message_text, message_type, client_id, created_at)
  SELECT requester_id, addressee_id, first_message, 'text', first_message_client_id, COALESCE(first_message_at, NOW())
    FROM held
  ON CONFLICT (sender_id, client_id) WHERE client_id IS NOT NULL DO NOTHING
  RETURNING *`;

/**
 * After an accept. Never throws: the friendship is already made, and an accept
 * must not be answered with a failure because the message behind it was not
 * moved. It is tried twice, and stays on the row when both fail.
 */
async function deliverFirstMessage(io, a, b) {
  let moved;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      moved = await pool.query(DELIVER_SQL, [a, b]);
      break;
    } catch (err) {
      console.error(`First message was not delivered (attempt ${attempt} of 2):`, err.message);
    }
  }
  const row = moved && moved.rows && moved.rows[0];
  if (!row) return;
  invalidateDmRelationshipCache(a, b);
  if (!io) return;
  try {
    const { rows: [sender] } = await pool.query(
      `SELECT name, CASE WHEN LENGTH(profile_image_url) > 12000 THEN NULL ELSE profile_image_url END AS image
         FROM users WHERE id = $1`,
      [row.sender_id]
    );
    // The two copies send_dm makes: the client id goes to its sender only.
    const { client_id: clientId, ...msg } = row;
    msg.sender_name = sender ? sender.name : '';
    msg.sender_image = sender ? sender.image : null;
    msg.reactions = [];
    io.to(`user:${row.receiver_id}`).emit('new_dm', msg);
    io.to(`user:${row.sender_id}`).emit('new_dm', { ...msg, status: 'sent', ...(clientId ? { client_id: clientId } : {}) });
  } catch (err) {
    // Stored, so the next read of either list has it.
    console.error('First message live delivery failed:', err.message);
  }
}

module.exports = { holdFirstMessage, deliverFirstMessage, FIRST_MESSAGE_MAX, FIRST_MESSAGE_TOO_LONG };
