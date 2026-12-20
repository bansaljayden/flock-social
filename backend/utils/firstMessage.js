// An accept moves it into the conversation; a decline, a cancel or a block leaves it
// undelivered.
const pool = require('../config/database');
const { invalidateDmRelationshipCache } = require('./relationships');

const FIRST_MESSAGE_MAX = 1000;
const FIRST_MESSAGE_TOO_LONG = `A first message can be up to ${FIRST_MESSAGE_MAX} characters.`;

/** Put a message on the caller's own outstanding request. */
async function holdFirstMessage(requesterId, addresseeId, text, clientId, rowId = null) {
  const put = await pool.query(
    `UPDATE friendships SET first_message = $3, first_message_client_id = $4, first_message_at = NOW(),
            first_message_hidden = (status = 'declined')
      WHERE requester_id = $1 AND addressee_id = $2
        AND status IN ('pending', 'declined') AND first_message IS NULL
        AND ($5::int IS NULL OR id = $5::int)
      RETURNING status`,
    [requesterId, addresseeId, text, clientId, rowId]
  );
  if (put.rows.length > 0) return { state: 'held', fresh: true, shown: put.rows[0].status === 'pending' };
  const has = await pool.query(
    `SELECT first_message, first_message_client_id FROM friendships
      WHERE requester_id = $1 AND addressee_id = $2
        AND status IN ('pending', 'declined') AND first_message IS NOT NULL
        AND ($3::int IS NULL OR id = $3::int)`,
    [requesterId, addresseeId, rowId]
  );
  if (has.rows.length === 0) return { state: 'none' };
  // The same send: written with the request a moment ago, or asked again
  // because its answer was lost.
  const same = clientId
    ? has.rows[0].first_message_client_id === clientId
    : has.rows[0].first_message === text;
  return { state: same ? 'held' : 'already', fresh: false };
}

// BOTH rows of a crossed pair: each can carry a message, the accept lands on one of them,
// and the cleanup that follows deletes the other.
const PAIR_CAN_TALK = `NOT EXISTS (SELECT 1 FROM users gone WHERE gone.id IN ($1, $2) AND COALESCE(gone.is_banned, FALSE))
       AND NOT EXISTS (SELECT 1 FROM user_blocks b
                        WHERE (b.blocker_id = $1 AND b.blocked_id = $2) OR (b.blocker_id = $2 AND b.blocked_id = $1))`;
const DELIVER_SQL = `
  WITH held AS (
    SELECT id, requester_id, addressee_id, first_message, first_message_client_id, first_message_at
      FROM friendships
     WHERE ((requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1))
       AND status IN ('accepted', 'pending', 'declined') AND first_message IS NOT NULL
       AND EXISTS (SELECT 1 FROM friendships yes
                    WHERE yes.status = 'accepted'
                      AND ((yes.requester_id = $1 AND yes.addressee_id = $2) OR (yes.requester_id = $2 AND yes.addressee_id = $1)))
       AND ${PAIR_CAN_TALK}
       FOR UPDATE
  ), cleared AS (
    UPDATE friendships f
       SET first_message = NULL, first_message_client_id = NULL, first_message_at = NULL
      FROM held WHERE f.id = held.id AND f.status = 'accepted'
  ), leftover AS (
    DELETE FROM friendships f USING held WHERE f.id = held.id AND f.status <> 'accepted'
  )
  INSERT INTO direct_messages (sender_id, receiver_id, message_text, message_type, client_id, created_at)
  SELECT requester_id, addressee_id, first_message, 'text', first_message_client_id, COALESCE(first_message_at, NOW())
    FROM held
  ON CONFLICT (sender_id, client_id) WHERE client_id IS NOT NULL DO NOTHING
  RETURNING *`;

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
  const rows = (moved && moved.rows) || [];
  if (rows.length === 0) return;
  invalidateDmRelationshipCache(a, b);
  if (!io) return;
  for (const row of rows.sort((x, y) => new Date(x.created_at) - new Date(y.created_at))) await announce(io, row);
}

/**
 * The ask is the yes, so the two are friends and this is an ordinary message: stored
 * here, because an app closed before the answer reached it would never send it.
 */
async function sendAsFriend(io, sender, to, text, clientId) {
  if (!text || !clientId) return;
  try {
    const { rows: [row] } = await pool.query(
      `INSERT INTO direct_messages (sender_id, receiver_id, message_text, message_type, client_id)
       SELECT $1::int, $2::int, $3::text, 'text', $4::varchar
        WHERE EXISTS (SELECT 1 FROM friendships yes WHERE yes.status = 'accepted'
                         AND ((yes.requester_id = $1 AND yes.addressee_id = $2) OR (yes.requester_id = $2 AND yes.addressee_id = $1)))
          AND ${PAIR_CAN_TALK}
       ON CONFLICT (sender_id, client_id) WHERE client_id IS NOT NULL DO NOTHING
       RETURNING *`,
      [sender.id, to, text, clientId]
    );
    if (!row) return;
    invalidateDmRelationshipCache(sender.id, to);
    if (io) await announce(io, row);
    // And a closed phone rings, as for any message. The app's own send after
    // this is a repeat, and a repeat rings nobody.
    const { pushIfOfflineDebounced } = require('../services/pushHelper');
    pushIfOfflineDebounced(io, to, sender.name, text.substring(0, 100),
      { type: 'dm_message', senderId: String(sender.id), dmId: String(row.id) })
      .catch((e) => console.error('First message push error:', e.message));
  } catch (err) {
    console.error('A message to somebody who had already asked was not stored, so the app sends it:', err.message);
  }
}

async function announce(io, row) {
  try {
    // Asked again here: a block or a ban that landed after the move.
    const { rows: [sender] } = await pool.query(
      `SELECT name, CASE WHEN LENGTH(profile_image_url) > 12000 THEN NULL ELSE profile_image_url END AS image
         FROM users WHERE id = $1 AND ${PAIR_CAN_TALK}`,
      [row.sender_id, row.receiver_id]
    );
    if (!sender) return;
    // The two copies send_dm makes: the client id goes to its sender only.
    const { client_id: clientId, ...msg } = row;
    msg.sender_name = sender.name;
    msg.sender_image = sender.image;
    msg.reactions = [];
    io.to(`user:${row.receiver_id}`).emit('new_dm', msg);
    io.to(`user:${row.sender_id}`).emit('new_dm', { ...msg, status: 'sent', ...(clientId ? { client_id: clientId } : {}) });
    // Delivered, when it reached a device, as both ordinary sends say it.
    // Required here because the socket module loads half the app.
    const { deliveredToLiveSocket, markDmDelivered } = require('../sockets/handlers');
    if (deliveredToLiveSocket(io, row.receiver_id)) {
      await markDmDelivered(io, row.receiver_id, row.sender_id, row.id, { blockChecked: true });
    }
  } catch (err) {
    // Stored, so the next read of either list has it.
    console.error('First message live delivery failed:', err.message);
  }
}

module.exports = { holdFirstMessage, deliverFirstMessage, sendAsFriend, PAIR_CAN_TALK, FIRST_MESSAGE_MAX, FIRST_MESSAGE_TOO_LONG };
