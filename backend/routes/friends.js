const crypto = require('crypto');
const express = require('express');
const { body, validationResult } = require('express-validator');
const pool = require('../config/database');
const { authenticate } = require('../middleware/auth');

const { pushIfOffline } = require('../services/pushHelper');
const { isBlockedBetween, getInvisibleUserIds } = require('../utils/blocks');
const { suggestableToSql } = require('../utils/invitesAndSuggestions');
const SUGGESTABLE_SQL = suggestableToSql('u', '$1');
const { createUserBudget } = require('../utils/probeBudget');
// One canonical form for a phone number, and a keyed digest to match it by.
const { normalizePhoneList, discoveryDigest } = require('../utils/phone');
// Shape before content — see validators/shape.js.
const { scalarOnly, freeText } = require('../validators/shape');
const { rejectIfProfane } = require('../utils/moderation');
// The one message a request can carry (migration 142).
const { holdFirstMessage, deliverFirstMessage, sendAsFriend, PAIR_CAN_TALK, FIRST_MESSAGE_MAX, FIRST_MESSAGE_TOO_LONG } = require('../utils/firstMessage');
// The sender's own photo for the live "wants to be friends" row. req.user
// never carries it; see utils/ownAvatar.js.
const { ownAvatar } = require('../utils/ownAvatar');
// The host a friend code's link is minted on, the same one a plan's invite
// link uses.
const { inviteBase } = require('../utils/inviteBase');
// Reads a friend code out of a link, the old QR JSON, a pasted sentence or a
// code typed any which way. See utils/friendCode.js.
const { createFriendCodeReader } = require('../utils/friendCode');
// Says when a spent contact allowance lifts. See utils/retryAfter.js.
const { refusalBody, waitPhrase } = require('../utils/retryAfter');

const router = express.Router();
router.use(authenticate);

// friendships table lives in migrations/003 — route-owned DDL raced the
// migration runner on fresh deployments (see REVIEW-ROUND5).

// /request and /add-by-code both say whether somebody is behind an id, and push to them,
// so the two share one budget.
const friendProbeBudget = createUserBudget({ name: 'friend-probe', hourly: 20, daily: 60 });

// A friend's link opens a sheet that shows who it belongs to before anything is sent (GET
// /by-code/:code), and only the tap on Send request adds them.
const PREVIEW_PASS_MS = 10 * 60 * 1000;
const PREVIEW_PASS_MAX = 20000;
const previewPasses = new Map(); // `${viewerId}:${targetId}` -> expiry (ms)

function grantPreviewPass(viewerId, targetId) {
  const key = `${Number(viewerId)}:${Number(targetId)}`;
  const now = Date.now();
  // Delete-then-set, so insertion order stays oldest-written first.
  previewPasses.delete(key);
  previewPasses.set(key, now + PREVIEW_PASS_MS);
  if (previewPasses.size > PREVIEW_PASS_MAX) {
    for (const [k, expires] of previewPasses) {
      if (expires <= now) previewPasses.delete(k);
    }
    // Dropping a live pass costs its holder one probe on their next add,
    // nothing more, so oldest-first is enough here.
    while (previewPasses.size > PREVIEW_PASS_MAX) {
      previewPasses.delete(previewPasses.keys().next().value);
    }
  }
}

function takePreviewPass(viewerId, targetId) {
  const key = `${Number(viewerId)}:${Number(targetId)}`;
  const expires = previewPasses.get(key);
  if (expires === undefined) return false;
  previewPasses.delete(key);
  return expires > Date.now();
}

// The app's own name for a send, by the rule the four send paths use
// (sockets/handlers.js readClientId). Required when it is needed, because that
// module pulls in most of the app.
const readClientId = (value) => require('../sockets/handlers').readClientId(value);

// Postgres INTEGER ceiling. An id past this reaches the query as an out-of-range
// value and comes back a 500 (which is itself a signal); it is a malformed id,
// so it is rejected as one.
const MAX_USER_ID = 2147483647;

// SHAPE BEFORE CONTENT. `{"user_id": [5]}` satisfies
// isInt({ min, max }) — express-validator stringifies a one-element array
// before testing it — and the value STAYS an array in req.body. On this route
// parseInt() below flattened it back to a number, so it was merely untidy; on
// /accept and /decline, which read `user_id` straight off the body, the array
// reached pg as a parameter for the INTEGER columns friendships.requester_id /
// addressee_id and came back a 500 rather than a 400. Same guard on all three
// so the three siblings cannot drift apart again. See validators/shape.js.
const scalarUserId = () =>
  scalarOnly(body('user_id'), 'user_id').isInt({ min: 1, max: MAX_USER_ID }).withMessage('user_id is required');

// Both request paths do the same thing: SELECT the existing friendship, branch
// on its `status`, then UPDATE by row id. Between those two statements the
// other person is looking at the same row on their own phone. The window is
// small and it is exactly the window that matters, because the two people
// involved are both acting on the same relationship at the same time — that is
// what a friend request IS.
//
//     UPDATE friendships SET status = 'pending', requester_id = $1,
//            addressee_id = $2 WHERE id = $3
async function reRequestDeclined(rowId, requesterId, addresseeId, viaCode = false, first = null) {
  try {
    // Naive column, so the window is read the way every other naive window in the
    // codebase is.
    const r = await pool.query(
      `UPDATE friendships SET status = 'pending', requester_id = $1, addressee_id = $2, created_at = NOW(), asked_at = NULL, via_code = $4,
              first_message = CASE WHEN requester_id = $1 AND status = 'declined' AND first_message IS NOT NULL THEN first_message ELSE $5::text END,
              first_message_client_id = CASE WHEN requester_id = $1 AND status = 'declined' AND first_message IS NOT NULL THEN first_message_client_id ELSE $6::varchar END,
              first_message_at = CASE WHEN requester_id = $1 AND status = 'declined' AND first_message IS NOT NULL THEN first_message_at WHEN $5::text IS NOT NULL THEN NOW() END,
              first_message_hidden = NULL
        WHERE id = $3 AND status IN ('declined', 'withdrawn')
          AND (requester_id <> $1 OR COALESCE(asked_at, created_at) < (NOW() AT TIME ZONE 'UTC') - INTERVAL '24 hours')
        RETURNING id`,
      [requesterId, addresseeId, rowId, viaCode === true, first ? first.text : null, first ? first.clientId : null]
    );
    if (r.rows.length > 0) return true;
    await pool.query(
      `UPDATE friendships SET status = 'declined', asked_at = NOW(), first_message = $3::text, first_message_client_id = $4,
              first_message_at = CASE WHEN $3::text IS NOT NULL THEN NOW() END, first_message_hidden = TRUE
        WHERE id = $1 AND status = 'withdrawn' AND requester_id = $2`,
      [rowId, requesterId, first ? first.text : null, first ? first.clientId : null]
    );
    return false;
  } catch (err) {
    if (err.code === '23505') return false;
    throw err;
  }
}

function ownOpenRequest(row, callerId) {
  return !!row && Number(row.requester_id) === Number(callerId)
    && (row.status === 'pending' || row.status === 'declined');
}

async function askedOverADayAgo(rowId) {
  const r = await pool.query(
    "SELECT 1 FROM friendships WHERE id = $1 AND COALESCE(asked_at, created_at) < (NOW() AT TIME ZONE 'UTC') - INTERVAL '24 hours'",
    [rowId]
  );
  return r.rows.length > 0;
}

async function renewPending(rowId, first = null) {
  const r = await pool.query(
    `UPDATE friendships f SET created_at = NOW(), asked_at = NULL,
            first_message = COALESCE(f.first_message, $2::text),
            first_message_client_id = CASE WHEN f.first_message IS NULL THEN $3::varchar ELSE f.first_message_client_id END,
            first_message_at = CASE WHEN f.first_message IS NULL AND $2::text IS NOT NULL THEN NOW() ELSE f.first_message_at END,
            first_message_hidden = CASE WHEN f.first_message IS NULL THEN NULL ELSE f.first_message_hidden END
       FROM (SELECT id, first_message IS NULL AS blank FROM friendships WHERE id = $1 FOR UPDATE) was
      WHERE f.id = was.id AND f.status = 'pending'
      RETURNING was.blank`,
    [rowId, first ? first.text : null, first ? first.clientId : null]
  );
  return !!first && r.rows.length > 0 && r.rows[0].blank === true;
}

async function announceRequest(io, sender, toId) {
  if (!io) return;
  const fromUserImage = await ownAvatar(sender.id);
  const { rows: [open] } = await pool.query(
    `SELECT first_message FROM friendships
      WHERE requester_id = $1 AND addressee_id = $2 AND status = 'pending' AND ${PAIR_CAN_TALK}`,
    [sender.id, toId]
  );
  if (!open) return;
  io.to(`user:${toId}`).emit('friend_request_received', {
    fromUserId: sender.id,
    fromUserName: sender.name,
    fromUserImage,
    ...(open.first_message ? { firstMessage: open.first_message } : {}),
  });
}

async function acceptPending(rowId) {
  const r = await pool.query(
    "UPDATE friendships SET status = 'accepted' WHERE id = $1 AND status = 'pending' RETURNING id",
    [rowId]
  );
  return r.rows.length > 0;
}

// Guarded by the status it read AND by whose request it is.
async function acceptDeclined(rowId, requesterId) {
  const r = await pool.query(
    "UPDATE friendships SET status = 'accepted' WHERE id = $1 AND status = 'declined' AND requester_id = $2 RETURNING id",
    [rowId, requesterId]
  );
  return r.rows.length > 0;
}

// The request the other person made, still answerable: pending, or declined
// by the caller (see acceptDeclined). Either way a request back is a yes.
function theirRequest(row, otherId) {
  return !!row && Number(row.requester_id) === Number(otherId)
    && (row.status === 'pending' || row.status === 'declined');
}

function acceptTheirRequest(row) {
  return row.status === 'pending' ? acceptPending(row.id) : acceptDeclined(row.id, row.requester_id);
}

// So the write is verified AFTER it lands: re-ask the block table, and if a
// block turned up while the write was in flight, undo the relationship the same
// way routes/moderation.js does — delete the pair's rows — and tell the caller.
async function severedByFreshBlock(a, b) {
  if (!await isBlockedBetween(a, b)) return false;
  try {
    await pool.query(
      `DELETE FROM friendships
        WHERE (requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1)`,
      [a, b]
    );
  } catch (err) {
    console.error('Post-write block separation failed:', err.message);
  }
  return true;
}

// It came back from Quick Add as a suggestion with a face and a mutual-friend
// count. A friend request aimed at it was accepted and answered "Friend request
// sent", so the sender watched a request sit on Pending forever against an
// account that can never sign in to accept it. A pending request it had sent
// BEFORE the ban stayed at the top of the victim's requests screen, actionable,
// and accepting it minted a live friendship. And GET /api/users/:id/card has
// refused banned rows since it was written, so the friends list was already
// offering a row whose profile card could not open.
//
//   PROBES fold the banned row into the miss they already have. POST /request
//   and POST /add-by-code answer their existing single `miss()`, and POST
//   /accept answers its existing "No pending request from this user", byte
//   for byte the answer a missing row and a blocked pair already get. A
//   distinguishable "that account is banned" would be a NEW oracle: it
//   confirms an id exists AND reports a moderation decision about a named
//   person to a stranger. Same rule routes/users.js's card probe and
//   routes/moderation.js's block probe were built on.
const NOT_BANNED_SQL = 'COALESCE(u.is_banned, FALSE) = FALSE';

// A crossed pair is an orphan that no screen can clear (§o round: "two things at once",
// the other direction).
async function collapseToOneFriendship(a, b, io) {
  await deliverFirstMessage(io, a, b);
  try {
    await pool.query(
      `DELETE FROM friendships
        WHERE ((requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1))
          AND first_message IS NULL
          AND (status = 'pending' OR status = 'declined' OR status = 'withdrawn'
               OR (status = 'accepted' AND id <> (
                     SELECT MIN(f2.id) FROM friendships f2
                      WHERE ((f2.requester_id = $1 AND f2.addressee_id = $2) OR (f2.requester_id = $2 AND f2.addressee_id = $1))
                        AND f2.status = 'accepted')))`,
      [a, b]
    );
  } catch (err) {
    console.error('Crossed-request cleanup failed (friendship is accepted regardless):', err.message);
  }
}

const PAIR_LOOKUP_SQL =
  `SELECT id, status, requester_id FROM friendships
   WHERE (requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1)
   ORDER BY CASE status WHEN 'accepted' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END, id
   LIMIT 1`;

// What the relationship is right now, for the caller who lost one of the races above.
function maskedStatus(row, callerId) {
  if (!row) return 'none';
  const mine = Number(row.requester_id) === Number(callerId);
  if (row.status === 'declined' && mine) return 'pending';
  if (row.status === 'withdrawn') return mine ? 'none' : 'declined';
  return row.status;
}

async function currentState(a, b) {
  const r = await pool.query(
    `SELECT id, status, requester_id FROM friendships
      WHERE (requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1)
      ORDER BY CASE status WHEN 'accepted' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END, id
      LIMIT 1`,
    [a, b]
  );
  const status = maskedStatus(r.rows[0], a) || 'none';
  if (status === 'accepted') return { message: 'Already friends', status: 'accepted' };
  if (status === 'pending') return { message: 'Friend request already sent', status: 'pending' };
  return { message: 'Friend request could not be sent. Try again.', status };
}

// POST /api/friends/request - Send a friend request
router.post('/request',
  scalarUserId(),
  freeText(body('message').optional({ values: 'null' }), 'message').isLength({ max: FIRST_MESSAGE_MAX }).withMessage(FIRST_MESSAGE_TOO_LONG),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const user_id = parseInt(req.body.user_id, 10);

      if (user_id === req.user.id) {
        return res.status(400).json({ error: 'Cannot send friend request to yourself' });
      }

      // Screened before anything is looked up, by the words alone, so a refusal says
      // nothing about who is behind the id.
      const firstMessage = typeof req.body.message === 'string' ? req.body.message : '';
      if (firstMessage && rejectIfProfane(res, firstMessage)) return;
      const clientId = readClientId(req.body.client_id);

      // The single response for "nothing here".
      const miss = () => res.status(404).json({ error: 'User not found' });

      // ORDERED, because there can be two rows. The unique constraint is on the
      // ORDERED pair, so a crossed request (A asks B while B asks A) leaves
      // (A,B) and (B,A) both present and legal. With no ORDER BY, `rows[0]` was
      // whatever Postgres handed back first, so the same pair of people got a
      // different answer to the same tap depending on physical row order —
      // including "friend request sent" to somebody they are already friends
      // with. Strongest state first: an accepted relationship is the truth
      // about these two people whatever else is lying around.
      const existing = await pool.query(PAIR_LOOKUP_SQL, [req.user.id, user_id]);

      // Charged on every probe at a stranger, hit or miss.
      const untouched = existing.rows.length > 0 && !existing.rows.some((r) => r.status === 'declined' || r.status === 'withdrawn');
      // Short-circuited, so a pass is spent only by a tap that would otherwise have been
      // charged.
      const mine = ownOpenRequest(existing.rows[0], req.user.id);
      const renewing = mine && await askedOverADayAgo(existing.rows[0].id)
        && (takePreviewPass(req.user.id, user_id) || friendProbeBudget.allow(req.user.id));
      const withinBudget = untouched
        || mine
        || theirRequest(existing.rows[0], user_id)
        || takePreviewPass(req.user.id, user_id)
        || friendProbeBudget.allow(req.user.id);

      // Deliberately queried even when the budget is spent, so the exhausted path does
      // the same work as a genuine miss and cannot be separated from it by response time.
      const userCheck = await pool.query('SELECT id, name, is_banned FROM users WHERE id = $1', [user_id]);
      if (!withinBudget || userCheck.rows.length === 0 || userCheck.rows[0].is_banned) {
        return miss();
      }

      // Mutual block — can't friend someone you (or they) blocked.
      if (await isBlockedBetween(req.user.id, user_id)) {
        return miss();
      }

      const io = req.app.get('io');

      // The other person is told when the request is new to them (`isNew`), or when a
      // request their list already shows has just gained its message.
      const first = firstMessage ? { text: firstMessage, clientId } : null;
      const answerPending = async (sentence, rowId, { isNew = false } = {}) => {
        if (!firstMessage) return res.json({ message: sentence, status: 'pending' });
        const put = await holdFirstMessage(req.user.id, user_id, firstMessage, clientId, rowId);
        if (put.state === 'none') {
          const now = await currentState(req.user.id, user_id);
          if (now.status === 'accepted') await sendAsFriend(io, req.user, user_id, firstMessage, clientId);
          return res.json(now);
        }
        if (isNew || (put.fresh && put.shown)) await announceRequest(io, req.user, user_id);
        return res.json({ message: sentence, status: 'pending', first_message: put.state });
      };

      if (existing.rows.length > 0) {
        const row = existing.rows[0];
        if (row.status === 'accepted') {
          return res.json({ message: 'Already friends', status: 'accepted' });
        }
        // If the OTHER person sent us a request, auto-accept, whether it is still waiting
        // or the caller declined it (acceptDeclined).
        if (theirRequest(row, user_id)) {
          if (!await acceptTheirRequest(row)) {
            return res.json(await currentState(req.user.id, user_id));
          }
          if (await severedByFreshBlock(req.user.id, user_id)) {
            return res.status(403).json({ error: 'You can no longer connect with this user.' });
          }
          await collapseToOneFriendship(req.user.id, user_id, io);
          await sendAsFriend(io, req.user, user_id, firstMessage, clientId);
          // Notify both sides
          if (io) {
            io.to(`user:${user_id}`).emit('friend_request_responded', { fromUserId: req.user.id, fromUserName: req.user.name, action: 'accepted' });
          }
          // A mutual request that accepted itself told the other side over the
          // socket only; an explicit accept also pushes. Same words, same type.
          pushIfOffline(io, user_id, 'You are now friends', `${req.user.name} accepted your friend request.`, { type: 'friend_accepted', fromUserId: String(req.user.id) })
            .catch((e) => console.error('Friend accepted push error:', e.message));
          return res.json({ message: `You and ${userCheck.rows[0].name} are now friends.`, status: 'accepted' });
        }
        if (mine && !renewing) {
          return await answerPending('Friend request already sent', row.id);
        }
        if (row.status === 'pending') {
          return await answerPending('Friend request already sent', row.id, { isNew: await renewPending(row.id, first) });
        }
        // A request the caller cancelled and is sending again is a new one to
        // them, declined before that or not, so it answers as a new one.
        const sentence = row.status === 'withdrawn' && Number(row.requester_id) === req.user.id
          ? `Friend request sent to ${userCheck.rows[0].name}`
          : 'Friend request already sent';
        // If declined, allow re-request — but only over a row that is STILL
        // declined. See reRequestDeclined() for what the unguarded version did.
        const revived = await reRequestDeclined(row.id, req.user.id, user_id, false, first);
        if (!revived) {
          const now = await currentState(req.user.id, user_id);
          return now.status === 'pending' ? await answerPending(sentence, row.id) : res.json(now);
        }
        if (!firstMessage) await announceRequest(io, req.user, user_id);
        // A requester asking again does not ring (see reRequestDeclined).
        if (Number(row.requester_id) === Number(user_id)) {
          pushIfOffline(io, user_id, 'New friend request', `${req.user.name} wants to be friends`, { type: 'friend_request', fromUserId: String(req.user.id) })
            .catch((e) => console.error('Friend request push error:', e.message));
        }
        // The same sentence a pending row gets: "sent to <name>" here and
        // "already sent" there told the requester which one they were.
        return await answerPending(sentence, row.id, { isNew: true });
      }

      // ON CONFLICT DO NOTHING, because the read above and this write are not
      // one operation (§O round: "two things at once"). friendships carries
      // UNIQUE(requester_id, addressee_id). Two taps of the same button, or the
      // client's own retry after a lost connection, both read "no relationship"
      // and both INSERT; the loser raised 23505 straight into the outer catch
      // and answered 500 — for a request that had in fact succeeded a
      // millisecond earlier, on a row already committed and a push already sent
      // to the other person. The user sees a failure, taps again, and the same
      // thing happens for as long as the row exists.
      const inserted = await pool.query(
        `INSERT INTO friendships (requester_id, addressee_id, status, first_message, first_message_client_id, first_message_at)
         VALUES ($1, $2, 'pending', $3::text, $4, CASE WHEN $3::text IS NOT NULL THEN NOW() END)
         ON CONFLICT (requester_id, addressee_id) DO NOTHING
         RETURNING id`,
        [req.user.id, user_id, firstMessage || null, firstMessage ? clientId : null]
      );

      if (inserted.rows.length === 0) {
        return await answerPending('Friend request already sent', null);
      }

      // Verify the write against a block that may have landed while it was in
      // flight — see severedByFreshBlock.
      if (await severedByFreshBlock(req.user.id, user_id)) {
        return res.status(403).json({ error: 'You can no longer connect with this user.' });
      }

      // A plain un-crossed request just sees its own row and takes the normal path.
      const after = await pool.query(PAIR_LOOKUP_SQL, [req.user.id, user_id]);
      const seen = after.rows[0];
      if (seen && seen.status === 'accepted') {
        // An accept landed between our insert and this read.
        await collapseToOneFriendship(req.user.id, user_id, io);
        return res.json({ message: `You and ${userCheck.rows[0].name} are now friends.`, status: 'accepted' });
      }
      if (seen && seen.status === 'pending' && seen.requester_id === user_id) {
        if (await acceptPending(seen.id)) {
          await collapseToOneFriendship(req.user.id, user_id, io);
          if (io) {
            io.to(`user:${user_id}`).emit('friend_request_responded', { fromUserId: req.user.id, fromUserName: req.user.name, action: 'accepted' });
          }
          // A mutual request that accepted itself told the other side over the
          // socket only; an explicit accept also pushes. Same words, same type.
          pushIfOffline(io, user_id, 'You are now friends', `${req.user.name} accepted your friend request.`, { type: 'friend_accepted', fromUserId: String(req.user.id) })
            .catch((e) => console.error('Friend accepted push error:', e.message));
          return res.json({ message: `You and ${userCheck.rows[0].name} are now friends.`, status: 'accepted' });
        }
        return res.json(await currentState(req.user.id, user_id));
      }

      // Every place this event leaves from sends the same three fields, the
      // socket relay in sockets/handlers.js included. With a first message it
      // leaves from answerPending instead, once the message is on the request.
      if (io && !firstMessage) io.to(`user:${user_id}`).emit('friend_request_received', { fromUserId: req.user.id, fromUserName: req.user.name, fromUserImage: await ownAvatar(req.user.id) });

      // // FIRE AND FORGET, on purpose.
      pushIfOffline(io, user_id,
        'New friend request',
        `${req.user.name} wants to be friends`,
        { type: 'friend_request', fromUserId: String(req.user.id) }
      ).catch((e) => console.error('Friend request push error:', e.message));

      await answerPending(`Friend request sent to ${userCheck.rows[0].name}`, inserted.rows[0].id, { isNew: true });
    } catch (err) {
      console.error('Friend request error:', err);
      res.status(500).json({ error: 'Failed to send friend request' });
    }
  }
);

// POST /api/friends/accept - Accept a friend request
router.post('/accept',
  scalarUserId(),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const { user_id } = req.body;

      // A block ends the pending request instead of leaving it as a live path back in.
      if (await isBlockedBetween(req.user.id, user_id)) {
        await pool.query(
          `DELETE FROM friendships
           WHERE status = 'pending'
             AND ((requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1))`,
          [req.user.id, user_id]
        );
        return res.status(404).json({ error: 'No pending request from this user' });
      }

      // The requester may have been banned since they asked. A request sent
      // before the ban is still a live pending row, and accepting it minted a
      // friendship with an account moderation has removed. That is the one
      // shape a ban most needs to stop, because the requests screen is where a
      // stranger
      // reaches a 13-year-old. Refused in the UPDATE itself rather than in a
      // second round trip: nothing matches, so the existing `rows.length === 0`
      // branch answers the same "No pending request from this user" a missing
      // row and a blocked pair already answer (see NOT_BANNED_SQL).
      const result = await pool.query(
        `UPDATE friendships SET status = 'accepted'
         WHERE requester_id = $1 AND addressee_id = $2 AND status IN ('pending', 'declined')
           AND EXISTS (SELECT 1 FROM users u WHERE u.id = $1 AND ${NOT_BANNED_SQL})
         RETURNING *`,
        [user_id, req.user.id]
      );

      if (result.rows.length === 0) {
        // The two people ARE friends — telling this caller "no pending request from this
        // user" about the friend they just made is the race leaking into the UI.
        const state = await currentState(req.user.id, user_id);
        if (state.status === 'accepted') {
          // Also the second tap after an accept that was cut short: whatever it
          // did not finish moving is moved now.
          await deliverFirstMessage(req.app.get('io'), req.user.id, user_id);
          return res.json({ message: 'Friend request accepted' });
        }
        return res.status(404).json({ error: 'No pending request from this user' });
      }

      // The blocked-early path above answers the same 404, so the two are
      // indistinguishable to the caller — and either way no friendship remains.
      if (await severedByFreshBlock(req.user.id, user_id)) {
        return res.status(404).json({ error: 'No pending request from this user' });
      }

      const io = req.app.get('io');
      await collapseToOneFriendship(req.user.id, user_id, io);

      // Notify the requester
      if (io) {
        io.to(`user:${user_id}`).emit('friend_request_responded', { fromUserId: req.user.id, fromUserName: req.user.name, action: 'accepted' });
      }

      res.json({ message: 'Friend request accepted' });

      // fromUserId is the accepter, whose name is in the body.
      try {
        await pushIfOffline(io, user_id,
          'You are now friends',
          `${req.user.name} accepted your friend request.`,
          { type: 'friend_accepted', fromUserId: String(req.user.id) }
        );
      } catch (pushErr) {
        console.error('Friend accepted push error:', pushErr.message);
      }
    } catch (err) {
      console.error('Accept friend error:', err);
      // headersSent: the push above runs post-response, so a failure that
      // reaches here must not attempt a second write to a finished response.
      if (!res.headersSent) res.status(500).json({ error: 'Failed to accept friend request' });
    }
  }
);

// GET /api/friends - List all accepted friends
router.get('/', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT u.id, u.name, CASE WHEN LENGTH(u.profile_image_url) > 12000 THEN NULL ELSE u.profile_image_url END AS profile_image_url, f.created_at AS friends_since
       FROM friendships f
       JOIN users u ON u.id = CASE WHEN f.requester_id = $1 THEN f.addressee_id ELSE f.requester_id END
       WHERE (f.requester_id = $1 OR f.addressee_id = $1) AND f.status = 'accepted'
         AND ${NOT_BANNED_SQL}
       ORDER BY u.name ASC`,
      [req.user.id]
    );
    // Mutual invisibility — hide blocked users from the friends list.
    const invisible = new Set(await getInvisibleUserIds(req.user.id));
    res.json({ friends: result.rows.filter((f) => !invisible.has(f.id)) });
  } catch (err) {
    console.error('Get friends error:', err);
    res.status(500).json({ error: 'Failed to get friends' });
  }
});

// GET /api/friends/pending - List pending friend requests received
router.get('/pending', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT u.id, u.name, CASE WHEN LENGTH(u.profile_image_url) > 12000 THEN NULL ELSE u.profile_image_url END AS profile_image_url, f.created_at,
              f.first_message
       FROM friendships f
       JOIN users u ON u.id = f.requester_id
       WHERE f.addressee_id = $1 AND f.status = 'pending'
         AND ${NOT_BANNED_SQL}
       ORDER BY f.created_at DESC`,
      [req.user.id]
    );
    const invisible = new Set(await getInvisibleUserIds(req.user.id));
    res.json({ requests: result.rows.filter((r) => !invisible.has(r.id)) });
  } catch (err) {
    console.error('Get pending requests error:', err);
    res.status(500).json({ error: 'Failed to get pending requests' });
  }
});

// POST /api/friends/decline - Decline a friend request
router.post('/decline',
  scalarUserId(),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const { user_id } = req.body;

      // The row STAYS, as 'declined'.
      const result = await pool.query(
        `UPDATE friendships SET status = 'declined'
         WHERE requester_id = $1 AND addressee_id = $2 AND status = 'pending'
         RETURNING id`,
        [user_id, req.user.id]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'No pending request from this user' });
      }

      res.json({ message: 'Friend request declined' });
    } catch (err) {
      console.error('Decline friend error:', err);
      res.status(500).json({ error: 'Failed to decline friend request' });
    }
  }
);

// DELETE /api/friends/:userId - Remove a friend or cancel outgoing request
router.delete('/:userId', async (req, res) => {
  try {
    const userId = parseInt(req.params.userId, 10);
    // Bounded to INT4: an id past MAX_USER_ID reaches the DELETE as an
    // out-of-range value and 500s instead of returning a clean 400.
    if (!Number.isInteger(userId) || userId < 1 || userId > MAX_USER_ID) {
      return res.status(400).json({ error: 'Invalid user ID' });
    }

    // A declined row belongs to the person who declined it.
    const result = await pool.query(
      `DELETE FROM friendships
       WHERE ((requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1))
         AND NOT (status IN ('declined', 'withdrawn') AND requester_id = $1)
       RETURNING id`,
      [req.user.id, userId]
    );

    if (result.rows.length === 0) {
      // The row stays, because it carries the one-a-day revive cooldown.
      const withdrawn = await pool.query(
        "UPDATE friendships SET status = 'withdrawn', first_message = NULL, first_message_client_id = NULL, first_message_at = NULL WHERE requester_id = $1 AND addressee_id = $2 AND status = 'declined' RETURNING id",
        [req.user.id, userId]
      );
      if (withdrawn.rows.length > 0) return res.json({ message: 'Removed' });
      return res.status(404).json({ error: 'No friendship found' });
    }

    res.json({ message: 'Removed' });
  } catch (err) {
    console.error('Remove friend error:', err);
    res.status(500).json({ error: 'Failed to remove friend' });
  }
});

// GET /api/friends/outgoing - List pending friend requests sent by current user
router.get('/outgoing', async (req, res) => {
  try {
    const result = await pool.query(
      // Vanishing is its own disclosure.
      `SELECT u.id, u.name, CASE WHEN LENGTH(u.profile_image_url) > 12000 THEN NULL ELSE u.profile_image_url END AS profile_image_url,
              COALESCE(f.asked_at, f.created_at) AS created_at
       FROM friendships f
       JOIN users u ON u.id = f.addressee_id
       WHERE f.requester_id = $1 AND f.status IN ('pending', 'declined')
         AND ${NOT_BANNED_SQL}
       ORDER BY COALESCE(f.asked_at, f.created_at) DESC`,
      [req.user.id]
    );
    // Same reason as /pending above.
    const invisible = new Set(await getInvisibleUserIds(req.user.id));
    res.json({ requests: result.rows.filter((r) => !invisible.has(r.id)) });
  } catch (err) {
    console.error('Get outgoing requests error:', err);
    res.status(500).json({ error: 'Failed to get outgoing requests' });
  }
});

// A second cancel of either finds nothing.
router.delete('/request/:userId', async (req, res) => {
  try {
    const userId = parseInt(req.params.userId, 10);
    // Bounded to INT4, as on DELETE /:userId.
    if (!Number.isInteger(userId) || userId < 1 || userId > MAX_USER_ID) {
      return res.status(400).json({ error: 'Invalid user ID' });
    }

    const cancelled = await pool.query(
      `DELETE FROM friendships
        WHERE requester_id = $1 AND addressee_id = $2 AND status = 'pending'
        RETURNING id`,
      [req.user.id, userId]
    );
    const withdrawn = await pool.query(
      `UPDATE friendships SET status = 'withdrawn', first_message = NULL, first_message_client_id = NULL, first_message_at = NULL
        WHERE requester_id = $1 AND addressee_id = $2 AND status = 'declined'
        RETURNING id`,
      [req.user.id, userId]
    );
    const friendsNow = await pool.query(
      `SELECT 1 FROM friendships f
         JOIN users u ON u.id = $2
        WHERE ((f.requester_id = $1 AND f.addressee_id = $2) OR (f.requester_id = $2 AND f.addressee_id = $1))
          AND f.status = 'accepted'
          AND ${NOT_BANNED_SQL}
        LIMIT 1`,
      [req.user.id, userId]
    );

    if (friendsNow.rows.length > 0) {
      return res.status(409).json({ error: "You're already friends.", status: 'accepted' });
    }
    if (cancelled.rows.length > 0 || withdrawn.rows.length > 0) {
      return res.json({ status: 'none' });
    }
    return res.status(404).json({ error: 'There is no request to cancel.' });
  } catch (err) {
    console.error('Cancel friend request error:', err);
    res.status(500).json({ error: 'Failed to cancel friend request' });
  }
});

// The photo is capped the way every other list here caps it: a stored avatar
// can be a data URL of hundreds of kilobytes (routes/users.js), this list is
// read on every visit to Add Friends, and twenty uncapped faces were megabytes
// on a bar's signal. Over 12,000 characters reads as null, which every client
// draws as the letter.
router.get('/suggestions', async (req, res) => {
  try {
    const result = await pool.query(
      `WITH mine AS (
         SELECT CASE WHEN requester_id = $1 THEN addressee_id ELSE requester_id END AS friend_id
           FROM friendships
          WHERE status = 'accepted' AND (requester_id = $1 OR addressee_id = $1)
       ), theirs AS (
         -- Either end of the friend's own rows. The old join only matched a
         -- friend who was the ADDRESSEE of f2, so every friend-of-a-friend
         -- where the friend had sent the request never surfaced.
         SELECT CASE WHEN f2.requester_id = m.friend_id THEN f2.addressee_id ELSE f2.requester_id END AS candidate
           FROM mine m
           JOIN friendships f2
             ON f2.status = 'accepted'
            AND (f2.requester_id = m.friend_id OR f2.addressee_id = m.friend_id)
       )
       SELECT u.id, u.name, CASE WHEN LENGTH(u.profile_image_url) > 12000 THEN NULL ELSE u.profile_image_url END AS profile_image_url, COUNT(*) AS mutual_count
       FROM theirs t
       JOIN users u ON u.id = t.candidate
       WHERE NOT EXISTS (
         SELECT 1 FROM friendships
         WHERE ((requester_id = $1 AND addressee_id = u.id) OR (requester_id = u.id AND addressee_id = $1))
           AND NOT (status = 'withdrawn' AND requester_id = $1)
       )
       AND NOT EXISTS (
         SELECT 1 FROM user_blocks
         WHERE (blocker_id = $1 AND blocked_id = u.id) OR (blocker_id = u.id AND blocked_id = $1)
       )
       AND u.id != $1
       AND ${NOT_BANNED_SQL}
       AND ${SUGGESTABLE_SQL}
       GROUP BY u.id, u.name, u.profile_image_url
       ORDER BY mutual_count DESC
       LIMIT 20`,
      [req.user.id]
    );
    res.json({ suggestions: result.rows });
  } catch (err) {
    // Fallback: return suggested users from shared flocks if mutual friends query fails
    console.error('Suggestions error (trying fallback):', err.message);
    try {
      const fallback = await pool.query(
        // Shared FLOCKS, not mutual friends.
        `SELECT u.id, u.name, CASE WHEN LENGTH(u.profile_image_url) > 12000 THEN NULL ELSE u.profile_image_url END AS profile_image_url, COUNT(fm2.flock_id) AS shared_flocks
         FROM flock_members fm1
         JOIN flock_members fm2 ON fm2.flock_id = fm1.flock_id AND fm2.user_id != fm1.user_id AND fm2.status = 'accepted'
         JOIN users u ON u.id = fm2.user_id
         WHERE fm1.user_id = $1 AND fm1.status = 'accepted'
         AND ${NOT_BANNED_SQL}
         AND ${SUGGESTABLE_SQL}
         AND NOT EXISTS (
           SELECT 1 FROM friendships
           WHERE ((requester_id = $1 AND addressee_id = u.id) OR (requester_id = u.id AND addressee_id = $1))
             AND NOT (status = 'withdrawn' AND requester_id = $1)
         )
         AND NOT EXISTS (
           SELECT 1 FROM user_blocks
           WHERE (blocker_id = $1 AND blocked_id = u.id) OR (blocker_id = u.id AND blocked_id = $1)
         )
         GROUP BY u.id, u.name, u.profile_image_url
         ORDER BY shared_flocks DESC
         LIMIT 20`,
        [req.user.id]
      );
      res.json({ suggestions: fallback.rows });
    } catch (err2) {
      console.error('Suggestions fallback error:', err2);
      res.status(500).json({ error: 'Failed to get suggestions' });
    }
  }
});

const FRIEND_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const FRIEND_CODE_LENGTH = 8;

function newFriendCode() {
  let body = '';
  // randomInt, not a byte modulo 31: 256 is not a multiple of 31, and the
  // remainder would make the first eight letters likelier than the rest.
  for (let i = 0; i < FRIEND_CODE_LENGTH; i++) body += FRIEND_CODE_ALPHABET[crypto.randomInt(FRIEND_CODE_ALPHABET.length)];
  return 'FLOCK-' + body;
}

// Nothing unreadable is guessed at: it comes back as '', which the format check at each
// door refuses.
const friendCodeFrom = createFriendCodeReader({ alphabet: FRIEND_CODE_ALPHABET, length: FRIEND_CODE_LENGTH });
const readFriendCode = (text) => friendCodeFrom(text, { origins: [inviteBase()] }) || '';

// What the code's owner is to the caller, as GET /by-code/:code reports it.
function previewStatus(row, callerId) {
  if (!row) return 'none';
  if (row.status === 'accepted') return 'accepted';
  if (row.status === 'pending' || row.status === 'declined') {
    return Number(row.requester_id) === Number(callerId) ? 'outgoing' : 'incoming';
  }
  return 'none';
}

// GET /api/friends/my-code - the caller's friend code, issued on first ask.
const qrCarriesLink = () => process.env.FRIEND_QR_LINK === 'true';
router.get('/my-code', async (req, res) => {
  try {
    const held = await pool.query('SELECT friend_code FROM users WHERE id = $1', [req.user.id]);
    let code = held.rows[0]?.friend_code || null;
    // COALESCE keeps a code another request issued between the read and the write, so two
    // tabs opening Add Friends at once agree on one code.
    for (let attempt = 0; !code && attempt < 5; attempt++) {
      try {
        const issued = await pool.query(
          'UPDATE users SET friend_code = COALESCE(friend_code, $2) WHERE id = $1 RETURNING friend_code',
          [req.user.id, newFriendCode()]
        );
        code = issued.rows[0]?.friend_code || null;
        if (!issued.rows.length) break;
      } catch (err) {
        if (err?.code !== '23505') throw err;
      }
    }
    if (!code) return res.status(500).json({ error: 'Failed to get friend code' });
    const url = `${inviteBase()}/add/${encodeURIComponent(code)}`;
    const qr = qrCarriesLink() ? url : JSON.stringify({ type: 'flock_friend', code });
    res.json({ code, url, qr, userId: req.user.id, name: req.user.name });
  } catch (err) {
    console.error('Friend code error:', err);
    res.status(500).json({ error: 'Failed to get friend code' });
  }
});

// GET /api/friends/by-code/:code - who a friend code belongs to, before
// anything is sent
//
// Opening /add/<code> shows a sheet with the person's name and face and the
// one thing a tap would do: send a request, accept the one they sent, or
// nothing, because the two are friends already or the code is the caller's
// own. Only that tap reaches POST /add-by-code, which accepts a pending
// request from the code's owner, so a link that added on open could make two
// people friends without either of them having looked.
router.get('/by-code/:code', async (req, res) => {
  try {
    // The same 512-character bound add-by-code puts on its body.
    const code = req.params.code.length <= 512 ? readFriendCode(req.params.code) : '';
    if (!/^FLOCK-[A-Z0-9]+$/.test(code)) {
      return res.status(400).json({ error: "That isn't a Flock code." });
    }

    // Byte for byte add-by-code's miss, so the two doors cannot be compared.
    const miss = () => res.status(404).json({ error: 'No user found with this code' });

    // users.friend_code is the only way from a code to a person (migration 079), so the
    // directory read comes first, as it does in add-by-code.
    const found = await pool.query(
      `SELECT id, name, is_banned,
              CASE WHEN LENGTH(profile_image_url) > 12000 THEN NULL ELSE profile_image_url END AS profile_image_url
         FROM users WHERE friend_code = $1`,
      [code]
    );
    const target = found.rows[0] || null;
    const who = target ? { id: target.id, name: target.name, profile_image_url: target.profile_image_url || null } : null;
    if (target && target.id === req.user.id) {
      return res.json({ user: who, status: 'self' });
    }

    // Asked even when the code names nobody (no account has id 0), so a code
    // nobody holds runs the same statements as a real one the budget refuses.
    const existing = await pool.query(PAIR_LOOKUP_SQL, [req.user.id, target ? target.id : 0]);
    // A request the caller cancelled reads as no row, and costs what no row does.
    const charged = maskedStatus(existing.rows[0], req.user.id) === 'none';
    const withinBudget = !charged || friendProbeBudget.allow(req.user.id);
    if (!withinBudget || !target || target.is_banned) {
      return miss();
    }
    if (await isBlockedBetween(req.user.id, target.id)) {
      return miss();
    }

    if (charged) grantPreviewPass(req.user.id, target.id);
    res.json({ user: who, status: previewStatus(existing.rows[0], req.user.id) });
  } catch (err) {
    console.error('Friend code preview error:', err);
    res.status(500).json({ error: 'Failed to look up that code' });
  }
});

// POST /api/friends/add-by-code - Add friend by their friend code
router.post('/add-by-code',
  scalarOnly(body('code'), 'friend code').trim().isLength({ min: 1, max: 512 }).withMessage('Friend code is required'),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      // Read in whatever shape it came (Add Friends rebuild, 2026-11-23): the
      // eight characters without FLOCK-, a space after the prefix, a full stop
      // after the code, a pasted invite, the QR's link or its old JSON all
      // used to be 'Invalid friend code format'. The format check stays as the
      // last word on what reaches the lookup.
      const code = readFriendCode(req.body.code);
      if (!/^FLOCK-[A-Z0-9]+$/.test(code)) {
        return res.status(400).json({ error: "That isn't a Flock code." });
      }

      // The single "no such code" response. Budget exhaustion answers with this
      // too — see the note on POST /request.
      const miss = () => res.status(404).json({ error: 'No user found with this code' });

      const userCheck = await pool.query('SELECT id, name, is_banned FROM users WHERE friend_code = $1', [code]);
      const target = userCheck.rows[0] || null;
      if (target && target.id === req.user.id) {
        return res.status(400).json({ error: "That's your own code." });
      }
      const targetUserId = target ? target.id : null;

      const existing = target
        ? await pool.query(PAIR_LOOKUP_SQL, [req.user.id, targetUserId])
        : { rows: [] };

      const untouched = existing.rows.length > 0 && !existing.rows.some((r) => r.status === 'declined' || r.status === 'withdrawn');
      // A code that names nobody has no pair to hold a pass for.
      const mine = ownOpenRequest(existing.rows[0], req.user.id);
      const renewing = mine && await askedOverADayAgo(existing.rows[0].id)
        && (takePreviewPass(req.user.id, targetUserId) || friendProbeBudget.allow(req.user.id));
      const withinBudget = untouched
        || mine
        || theirRequest(existing.rows[0], targetUserId)
        || (target !== null && takePreviewPass(req.user.id, targetUserId))
        || friendProbeBudget.allow(req.user.id);

      // Same single miss for no code, a banned account and a spent budget. See
      // NOT_BANNED_SQL.
      if (!withinBudget || !target || target.is_banned) {
        return miss();
      }

      // Mutual block — can't friend someone you (or they) blocked.
      // Same as /request above: a block reads as a miss.
      if (await isBlockedBetween(req.user.id, targetUserId)) {
        return miss();
      }

      // THE OTHER ACCOUNT, AS EVERY SUCCESS BELOW DESCRIBES IT: an id and a
      // name. The directory row also carries is_banned, which the miss above
      // needed and nobody on the other end of a friend code does. It went out
      // verbatim on every one of these responses, a moderation field about
      // another person, always false by this point and still not the
      // caller's to read. The app reads `user.id` alone.
      const who = { id: target.id, name: target.name };

      const io = req.app.get('io');

      if (existing.rows.length > 0) {
        const row = existing.rows[0];
        if (row.status === 'accepted') {
          return res.json({ message: `Already friends with ${who.name}`, status: 'accepted', user: who });
        }
        if (theirRequest(row, targetUserId)) {
          if (!await acceptTheirRequest(row)) {
            return res.json({ ...await currentState(req.user.id, targetUserId), user: who });
          }
          if (await severedByFreshBlock(req.user.id, targetUserId)) {
            return res.status(403).json({ error: 'You can no longer connect with this user.' });
          }
          await collapseToOneFriendship(req.user.id, targetUserId, io);
          if (io) io.to(`user:${targetUserId}`).emit('friend_request_responded', { fromUserId: req.user.id, fromUserName: req.user.name, action: 'accepted' });
          pushIfOffline(io, targetUserId, 'You are now friends', `${req.user.name} accepted your friend request.`, { type: 'friend_accepted', fromUserId: String(req.user.id) })
            .catch((e) => console.error('Friend accepted push error:', e.message));
          return res.json({ message: `You and ${who.name} are now friends.`, status: 'accepted', user: who });
        }
        if (mine && !renewing) {
          return res.json({ message: 'Friend request already sent', status: 'pending', user: who });
        }
        if (row.status === 'pending') {
          await renewPending(row.id);
          return res.json({ message: 'Friend request already sent', status: 'pending', user: who });
        }
        const sentence = row.status === 'withdrawn' && Number(row.requester_id) === req.user.id
          ? `Friend request sent to ${who.name}`
          : 'Friend request already sent';
        if (!await reRequestDeclined(row.id, req.user.id, targetUserId, true)) {
          const now = await currentState(req.user.id, targetUserId);
          return res.json({ ...now, ...(now.status === 'pending' ? { message: sentence } : {}), user: who });
        }
        await announceRequest(io, req.user, targetUserId);
        // A first request from the person who declined rings; see POST /request.
        if (Number(row.requester_id) === Number(targetUserId)) {
          pushIfOffline(io, targetUserId, 'New friend request', `${req.user.name} wants to be friends`, { type: 'friend_request', fromUserId: String(req.user.id) })
            .catch((e) => console.error('Friend request push error:', e.message));
        }
        // Same sentence as a pending row; see POST /request.
        return res.json({ message: sentence, status: 'pending', user: who });
      }

      // Conflict-tolerant insert, post-write block verify, and the crossed-pair
      // convergence re-read — same three steps, same reasons, as POST /request.
      const inserted = await pool.query(
        `INSERT INTO friendships (requester_id, addressee_id, status, via_code)
         VALUES ($1, $2, 'pending', TRUE)
         ON CONFLICT (requester_id, addressee_id) DO NOTHING
         RETURNING id`,
        [req.user.id, targetUserId]
      );
      if (inserted.rows.length === 0) {
        return res.json({ message: 'Friend request already sent', status: 'pending', user: who });
      }

      if (await severedByFreshBlock(req.user.id, targetUserId)) {
        return res.status(403).json({ error: 'You can no longer connect with this user.' });
      }

      const after = await pool.query(PAIR_LOOKUP_SQL, [req.user.id, targetUserId]);
      const seen = after.rows[0];
      if (seen && seen.status === 'accepted') {
        await collapseToOneFriendship(req.user.id, targetUserId, io);
        return res.json({ message: `You and ${who.name} are now friends.`, status: 'accepted', user: who });
      }
      if (seen && seen.status === 'pending' && seen.requester_id === targetUserId) {
        if (await acceptPending(seen.id)) {
          await collapseToOneFriendship(req.user.id, targetUserId, io);
          if (io) io.to(`user:${targetUserId}`).emit('friend_request_responded', { fromUserId: req.user.id, fromUserName: req.user.name, action: 'accepted' });
          pushIfOffline(io, targetUserId, 'You are now friends', `${req.user.name} accepted your friend request.`, { type: 'friend_accepted', fromUserId: String(req.user.id) })
            .catch((e) => console.error('Friend accepted push error:', e.message));
          return res.json({ message: `You and ${who.name} are now friends.`, status: 'accepted', user: who });
        }
        return res.json({ ...await currentState(req.user.id, targetUserId), user: who });
      }

      // With the sender's capped photo, as on POST /request.
      if (io) io.to(`user:${targetUserId}`).emit('friend_request_received', { fromUserId: req.user.id, fromUserName: req.user.name, fromUserImage: await ownAvatar(req.user.id) });
      // // FIRE AND FORGET, on purpose.
      pushIfOffline(io, targetUserId,
        'New friend request',
        `${req.user.name} wants to be friends`,
        { type: 'friend_request', fromUserId: String(req.user.id) }
      ).catch((e) => console.error('Friend request push error:', e.message));
      res.json({ message: `Friend request sent to ${who.name}`, status: 'pending', user: who });
    } catch (err) {
      console.error('Add by code error:', err);
      res.status(500).json({ error: 'Failed to add friend by code' });
    }
  }
);

// A user is findable by number only while users.phone_discoverable is TRUE (migration
// 051).
const MAX_SYNC_PHONES = 200;
const contactSyncBudget = createUserBudget({ name: 'contact-sync', hourly: 3, daily: 10 });
const phoneLookupBudget = createUserBudget({ name: 'phone-lookup', hourly: 20, daily: 60 });

// POST /api/friends/find-by-phone - resolve phone numbers to Flock accounts
router.post('/find-by-phone',
  body('phones').isArray({ min: 1 }).withMessage('Phone numbers array required'),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const { phones } = req.body;
      // Bounded before anything else: the list is walked, normalised and hashed, so an
      // unbounded array is CPU on the only thread.
      if (!Array.isArray(phones) || phones.length > MAX_SYNC_PHONES) {
        return res.status(400).json({ error: `Sync up to ${MAX_SYNC_PHONES} contacts at a time` });
      }

      const numbers = normalizePhoneList(phones, MAX_SYNC_PHONES);
      if (numbers.length === 0) return res.json({ users: [], checked: 0 });

      const budget = numbers.length === 1 ? phoneLookupBudget : contactSyncBudget;
      if (!budget.allow(req.user.id)) {
        // This says nothing about anybody: it is the caller's own allowance, the same
        // whatever numbers they sent.
        const wait = budget.retryAfterMs(req.user.id);
        return res.status(429).json(refusalBody(res, wait, numbers.length === 1
          ? `You have looked up several numbers already. Try again ${waitPhrase(wait)}.`
          : `You have synced your contacts a few times already. Try again ${waitPhrase(wait)}.`));
      }

      // A null digest means the server holds no key at all, which disables the
      // feature rather than degrading it to something reversible.
      const digests = numbers.map((n) => discoveryDigest(n)).filter(Boolean);
      if (digests.length === 0) {
        console.error('Find by phone: no discovery key configured (CONTACT_DISCOVERY_SECRET / JWT_SECRET)');
        return res.json({ users: [], checked: numbers.length });
      }

      // Equality on an indexed digest, gated on consent.
      const result = await pool.query(
        `SELECT id, name, CASE WHEN LENGTH(profile_image_url) > 12000 THEN NULL ELSE profile_image_url END AS profile_image_url FROM users
          WHERE phone_hash = ANY($2::text[])
            AND phone_discoverable
            AND id != $1
            AND COALESCE(is_banned, FALSE) = FALSE
            AND NOT EXISTS (
              SELECT 1 FROM user_blocks
               WHERE (blocker_id = $1 AND blocked_id = users.id)
                  OR (blocker_id = users.id AND blocked_id = $1)
            )
          ORDER BY id
          LIMIT ${MAX_SYNC_PHONES}`,
        [req.user.id, digests]
      );

      // Get friendship statuses
      const userIds = result.rows.map(u => u.id);
      let friendshipMap = {};
      if (userIds.length > 0) {
        const friendships = await pool.query(
          `SELECT
            CASE WHEN requester_id = $1 THEN addressee_id ELSE requester_id END AS friend_id,
            status, requester_id
           FROM friendships
           WHERE (requester_id = $1 OR addressee_id = $1)
           AND (requester_id = ANY($2::int[]) OR addressee_id = ANY($2::int[]))`,
          [req.user.id, userIds]
        );
        // A declined row reads as pending to the person declined; see maskedStatus.
        const rank = (f) => (f.status === 'accepted' ? 3 : theirRequest(f, f.friend_id) ? 2 : f.status === 'withdrawn' ? 0 : 1);
        friendships.rows.slice().sort((a, b) => rank(a) - rank(b)).forEach(f => {
          const status = maskedStatus(f, req.user.id);
          if (status !== 'none') friendshipMap[f.friend_id] = status;
          if (theirRequest(f, f.friend_id)) friendshipMap[f.friend_id] = 'incoming';
        });
      }

      const users = result.rows.map(u => ({
        id: u.id,
        name: u.name,
        profile_image_url: u.profile_image_url,
        friendship_status: friendshipMap[u.id] || null,
      }));

      res.json({ users, checked: numbers.length });
    } catch (err) {
      console.error('Find by phone error:', err);
      res.status(500).json({ error: 'Failed to search contacts' });
    }
  }
);

// GET /api/friends/status/:userId - Check friendship status with a specific user
router.get('/status/:userId', async (req, res) => {
  try {
    const userId = parseInt(req.params.userId, 10);
    if (!Number.isInteger(userId) || userId <= 0 || userId > MAX_USER_ID) {
      return res.status(400).json({ error: 'Invalid user ID' });
    }
    // A block either way is no relationship at all, and so is a ban: the same { status:
    // 'none' } an id with no row gets, with no requester_id beside it.
    if (await isBlockedBetween(req.user.id, userId)) {
      return res.json({ status: 'none' });
    }
    const result = await pool.query(
      `SELECT f.status, f.requester_id FROM friendships f
         JOIN users u ON u.id = $2
       WHERE ((f.requester_id = $1 AND f.addressee_id = $2) OR (f.requester_id = $2 AND f.addressee_id = $1))
         AND ${NOT_BANNED_SQL}`,
      [req.user.id, userId]
    );
    if (result.rows.length === 0) {
      return res.json({ status: 'none' });
    }
    // Masked for the requester of a declined row; see maskedStatus.
    const status = maskedStatus(result.rows[0], req.user.id);
    if (status === 'none') return res.json({ status: 'none' });
    res.json({ status, requester_id: result.rows[0].requester_id });
  } catch (err) {
    console.error('Friend status error:', err);
    res.status(500).json({ error: 'Failed to check friendship status' });
  }
});

module.exports = router;

// The budgets above are process-wide in-memory state, so a test suite needs a way to
// start each case from a clean allowance.
module.exports.__resetBudgets = () => {
  friendProbeBudget.reset();
  contactSyncBudget.reset();
  phoneLookupBudget.reset();
  // A pass is spent budget held over, so it starts clean with the budgets.
  previewPasses.clear();
};

module.exports.__budgetLimits = () => ({
  friendProbe: friendProbeBudget.limits,
  contactSync: contactSyncBudget.limits,
  phoneLookup: phoneLookupBudget.limits,
});

module.exports.__test = {
  maskedStatus, newFriendCode, readFriendCode, previewStatus,
  previewPassCount: () => previewPasses.size,
  PREVIEW_PASS_MS,
};
