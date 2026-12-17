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
 *
 * `rowId` is the request this send was for. Cancelled meanwhile and asked again
 * from another device, there is a different one, and these words are not its.
 */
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

// Move whatever the pair's requests were carrying into the conversation, once
// the two are friends. BOTH rows of a crossed pair: each can carry a message,
// the accept lands on one of them, and the cleanup that follows deletes the
// other. One statement, so the message is never in both places or in neither, and FOR
// UPDATE makes a second accept that raced this one find nothing left to move.
// It keeps the time it was written: "tonight?" from yesterday must not read as
// today. The client id goes with it, so the sender's bubble settles on the row
// and a repeat of the same send is recognised (migration 141).
//
// Nothing is moved while one of them is banned or has blocked the other. The
// message stays on the row, as the friendship itself does under a ban.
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

/**
 * After an accept. Never throws: the friendship is already made, and an accept
 * must not be answered with a failure because the message behind it was not
 * moved. It is tried twice, and stays on the row when both fail.
 *
 * AN ACCEPT CAN STILL END WITHOUT THIS (the process stopped between the two, or
 * an older one took the accept), so it is safe to call at any time, and GET
 * /api/dm calls it for a message it finds left behind on a friendship.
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
  const rows = (moved && moved.rows) || [];
  if (rows.length === 0) return;
  invalidateDmRelationshipCache(a, b);
  if (!io) return;
  for (const row of rows.sort((x, y) => new Date(x.created_at) - new Date(y.created_at))) await announce(io, row);
}

/**
 * What somebody wrote while asking a person who had already asked them. The ask
 * is the yes, so the two are friends and this is an ordinary message: stored
 * here, because an app closed before the answer reached it would never send it.
 * The app sends it again under the same client id, which is a repeat; without
 * one that could not be told, so nothing is stored. Never throws.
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
