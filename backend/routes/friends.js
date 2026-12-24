const crypto = require('crypto');
const express = require('express');
const { body } = require('express-validator');
const pool = require('../config/database');
const { authenticate } = require('../middleware/auth');

const { pushIfOffline } = require('../services/pushHelper');
const { isBlockedBetween, getInvisibleUserIds } = require('../utils/blocks');
const { suggestableToSql } = require('../utils/invitesAndSuggestions');
const SUGGESTABLE_SQL = suggestableToSql('u', '$1');
const { createUserBudget } = require('../utils/probeBudget');
const { normalizePhoneList, discoveryDigest } = require('../utils/phone');
const { scalarOnly, freeText, rejectInvalid } = require('../validators/shape');
const { rejectIfProfane } = require('../utils/moderation');
// The one message a request can carry (migration 142).
const { holdFirstMessage, deliverFirstMessage, sendAsFriend, PAIR_CAN_TALK, FIRST_MESSAGE_MAX, FIRST_MESSAGE_TOO_LONG } = require('../utils/firstMessage');
// req.user never carries it.
const { ownAvatar } = require('../utils/ownAvatar');
// As a plan's invite link.
const { inviteBase } = require('../utils/inviteBase');
// From a link, the old QR JSON, a pasted sentence or a code typed any way.
const { createFriendCodeReader } = require('../utils/friendCode');
// Says when a spent contact allowance lifts. See utils/retryAfter.js.
const { refusalBody, waitPhrase } = require('../utils/retryAfter');

const router = express.Router();
router.use(authenticate);

// Both say whether somebody is behind an id, so they share one budget.
const friendProbeBudget = createUserBudget({ name: 'friend-probe', hourly: 20, daily: 60 });

// A friend's link shows who it belongs to first; only the tap on Send request adds them.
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

// Required when needed, because that module pulls in most of the app.
const readClientId = (value) => require('../sockets/handlers').readClientId(value);

// Ids are INT4: a larger one would be a 500.
const MAX_USER_ID = 2147483647;

// isInt accepts `[5]`, which would reach the column as an array.
const scalarUserId = () =>
  scalarOnly(body('user_id'), 'user_id').isInt({ min: 1, max: MAX_USER_ID }).withMessage('user_id is required');

// The UPDATE repeats the status it was read with, because the other person can act on the row in
// between.
async function reRequestDeclined(rowId, requesterId, addresseeId, viaCode = false, first = null) {
  try {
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

// Pending, or declined by the caller: either way a request back is a yes.
function theirRequest(row, otherId) {
  return !!row && Number(row.requester_id) === Number(otherId)
    && (row.status === 'pending' || row.status === 'declined');
}

function acceptTheirRequest(row) {
  return row.status === 'pending' ? acceptPending(row.id) : acceptDeclined(row.id, row.requester_id);
}

// Asked again after the write: a block that landed meanwhile undoes the friendship, as in
// routes/moderation.js.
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

// A banned account gets the answer a missing one does, so nobody learns the id exists or what a
// moderator decided.
const NOT_BANNED_SQL = 'COALESCE(u.is_banned, FALSE) = FALSE';

// A crossed pair is an orphan that no screen can clear.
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

router.post('/request',
  scalarUserId(),
  freeText(body('message').optional({ values: 'null' }), 'message').isLength({ max: FIRST_MESSAGE_MAX }).withMessage(FIRST_MESSAGE_TOO_LONG),
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

      const user_id = parseInt(req.body.user_id, 10);

      if (user_id === req.user.id) {
        return res.status(400).json({ error: 'Cannot send friend request to yourself' });
      }

      // By the words alone, so a refusal says nothing about the id.
      const firstMessage = typeof req.body.message === 'string' ? req.body.message : '';
      if (firstMessage && rejectIfProfane(res, firstMessage)) return;
      const clientId = readClientId(req.body.client_id);

      // The single response for "nothing here".
      const miss = () => res.status(404).json({ error: 'User not found' });

      // A crossed request leaves two rows. Strongest first, so one accepted row answers for the
      // pair.
      const existing = await pool.query(PAIR_LOOKUP_SQL, [req.user.id, user_id]);

      // Charged on every probe at a stranger, hit or miss.
      const untouched = existing.rows.length > 0 && !existing.rows.some((r) => r.status === 'declined' || r.status === 'withdrawn');
      // So a pass is spent only by a tap that would have been charged.
      const mine = ownOpenRequest(existing.rows[0], req.user.id);
      const renewing = mine && await askedOverADayAgo(existing.rows[0].id)
        && (takePreviewPass(req.user.id, user_id) || friendProbeBudget.allow(req.user.id));
      const withinBudget = untouched
        || mine
        || theirRequest(existing.rows[0], user_id)
        || takePreviewPass(req.user.id, user_id)
        || friendProbeBudget.allow(req.user.id);

      // Asked even with the budget spent, so response time gives nothing away.
      const userCheck = await pool.query('SELECT id, name, is_banned FROM users WHERE id = $1', [user_id]);
      if (!withinBudget || userCheck.rows.length === 0 || userCheck.rows[0].is_banned) {
        return miss();
      }

      if (await isBlockedBetween(req.user.id, user_id)) {
        return miss();
      }

      const io = req.app.get('io');

      // `isNew`: the request is new to them, or it has just gained its message.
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
        // Waiting, or declined by the caller (acceptDeclined).
        if (theirRequest(row, user_id)) {
          if (!await acceptTheirRequest(row)) {
            return res.json(await currentState(req.user.id, user_id));
          }
          if (await severedByFreshBlock(req.user.id, user_id)) {
            return res.status(403).json({ error: 'You can no longer connect with this user.' });
          }
          await collapseToOneFriendship(req.user.id, user_id, io);
          await sendAsFriend(io, req.user, user_id, firstMessage, clientId);
          if (io) {
            io.to(`user:${user_id}`).emit('friend_request_responded', { fromUserId: req.user.id, fromUserName: req.user.name, action: 'accepted' });
          }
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
        // To them it is a new request, so it answers as one.
        const sentence = row.status === 'withdrawn' && Number(row.requester_id) === req.user.id
          ? `Friend request sent to ${userCheck.rows[0].name}`
          : 'Friend request already sent';
        // Only over a row that is still declined.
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
        // The words a pending row gets, so the requester cannot tell which it was.
        return await answerPending(sentence, row.id, { isNew: true });
      }

      // Two taps can both read "no relationship". The second answers as already sent.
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

      // A block may have landed meanwhile.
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
          pushIfOffline(io, user_id, 'You are now friends', `${req.user.name} accepted your friend request.`, { type: 'friend_accepted', fromUserId: String(req.user.id) })
            .catch((e) => console.error('Friend accepted push error:', e.message));
          return res.json({ message: `You and ${userCheck.rows[0].name} are now friends.`, status: 'accepted' });
        }
        return res.json(await currentState(req.user.id, user_id));
      }

      // The same three fields everywhere. With a first message, answerPending sends it.
      if (io && !firstMessage) io.to(`user:${user_id}`).emit('friend_request_received', { fromUserId: req.user.id, fromUserName: req.user.name, fromUserImage: await ownAvatar(req.user.id) });

      // // fire and forget, on purpose.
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

router.post('/accept',
  scalarUserId(),
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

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

      // Refused in the UPDATE, so a requester banned since gets a missing row's answer.
      const result = await pool.query(
        `UPDATE friendships SET status = 'accepted'
         WHERE requester_id = $1 AND addressee_id = $2 AND status IN ('pending', 'declined')
           AND EXISTS (SELECT 1 FROM users u WHERE u.id = $1 AND ${NOT_BANNED_SQL})
         RETURNING *`,
        [user_id, req.user.id]
      );

      if (result.rows.length === 0) {
        // They are friends, so this must not say there is no request.
        const state = await currentState(req.user.id, user_id);
        if (state.status === 'accepted') {
          // Also a second tap after an accept that was cut short.
          await deliverFirstMessage(req.app.get('io'), req.user.id, user_id);
          return res.json({ message: 'Friend request accepted' });
        }
        return res.status(404).json({ error: 'No pending request from this user' });
      }

      // The same 404 as above, and no friendship remains.
      if (await severedByFreshBlock(req.user.id, user_id)) {
        return res.status(404).json({ error: 'No pending request from this user' });
      }

      const io = req.app.get('io');
      await collapseToOneFriendship(req.user.id, user_id, io);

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
      // The push runs after the response, so a failure must not answer twice.
      if (!res.headersSent) res.status(500).json({ error: 'Failed to accept friend request' });
    }
  }
);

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

router.post('/decline',
  scalarUserId(),
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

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

router.delete('/:userId', async (req, res) => {
  try {
    const userId = parseInt(req.params.userId, 10);
    // Past INT4 it would be a 500.
    if (!Number.isInteger(userId) || userId < 1 || userId > MAX_USER_ID) {
      return res.status(400).json({ error: 'Invalid user ID' });
    }

    // A declined row belongs to the person who declined it.
    const result = await pool.query(
      `DELETE FROM friendships
       WHERE ((requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1))
         AND NOT (status IN ('declined', 'withdrawn') AND requester_id = $1)
       RETURNING id, status`,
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

    // Each leaves the other's Tonight list, with the event a cleared status sends.
    const io = req.app.get('io');
    if (io && result.rows.some((r) => r.status === 'accepted')) {
      io.to(`user:${userId}`).emit('availability_updated', { userId: req.user.id, status: null });
      io.to(`user:${req.user.id}`).emit('availability_updated', { userId, status: null });
    }
    res.json({ message: 'Removed' });
  } catch (err) {
    console.error('Remove friend error:', err);
    res.status(500).json({ error: 'Failed to remove friend' });
  }
});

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

// Photos over 12,000 characters read as null, which clients draw as the letter: a stored avatar can
// be hundreds of kilobytes.
router.get('/suggestions', async (req, res) => {
  try {
    const result = await pool.query(
      `WITH mine AS (
         SELECT CASE WHEN requester_id = $1 THEN addressee_id ELSE requester_id END AS friend_id
           FROM friendships
          WHERE status = 'accepted' AND (requester_id = $1 OR addressee_id = $1)
       ), theirs AS (
         -- Either end of the friend's own rows, whoever sent the request.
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
  // 256 is not a multiple of 31, so a byte modulo 31 would favour some letters.
  for (let i = 0; i < FRIEND_CODE_LENGTH; i++) body += FRIEND_CODE_ALPHABET[crypto.randomInt(FRIEND_CODE_ALPHABET.length)];
  return 'FLOCK-' + body;
}

// Unreadable comes back as '', which each route refuses.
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
    // So two tabs opened at once agree on one code.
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

// Who a code belongs to, before anything is sent. POST /add-by-code accepts a pending request, so
// opening a link must not reach it.
router.get('/by-code/:code', async (req, res) => {
  try {
    // The same 512-character bound add-by-code puts on its body.
    const code = req.params.code.length <= 512 ? readFriendCode(req.params.code) : '';
    if (!/^FLOCK-[A-Z0-9]+$/.test(code)) {
      return res.status(400).json({ error: "That isn't a Flock code." });
    }

    // Byte for byte add-by-code's miss, so the two doors cannot be compared.
    const miss = () => res.status(404).json({ error: 'No user found with this code' });

    // The only way from a code to a person (migration 079).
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

    // Asked even when nobody has the code, so both cases run the same statements.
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

router.post('/add-by-code',
  scalarOnly(body('code'), 'friend code').trim().isLength({ min: 1, max: 512 }).withMessage('Friend code is required'),
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

      // However people paste it. The format check has the last word.
      const code = readFriendCode(req.body.code);
      if (!/^FLOCK-[A-Z0-9]+$/.test(code)) {
        return res.status(400).json({ error: "That isn't a Flock code." });
      }

      // A spent budget answers with this too.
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

      // One miss for no code, a banned account and a spent budget.
      if (!withinBudget || !target || target.is_banned) {
        return miss();
      }

      // A block reads as a miss.
      if (await isBlockedBetween(req.user.id, targetUserId)) {
        return miss();
      }

      // The row also has is_banned, which is not the caller's to read.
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
      // // fire and forget, on purpose.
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

// Findable only while users.phone_discoverable is TRUE (migration 051).
const MAX_SYNC_PHONES = 200;
const contactSyncBudget = createUserBudget({ name: 'contact-sync', hourly: 3, daily: 10 });
const phoneLookupBudget = createUserBudget({ name: 'phone-lookup', hourly: 20, daily: 60 });

router.post('/find-by-phone',
  body('phones').isArray({ min: 1 }).withMessage('Phone numbers array required'),
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

      const { phones } = req.body;
      // Bounded first: each number is normalised and hashed on the only thread.
      if (!Array.isArray(phones) || phones.length > MAX_SYNC_PHONES) {
        return res.status(400).json({ error: `Sync up to ${MAX_SYNC_PHONES} contacts at a time` });
      }

      const numbers = normalizePhoneList(phones, MAX_SYNC_PHONES);
      if (numbers.length === 0) return res.json({ users: [], checked: 0 });

      const budget = numbers.length === 1 ? phoneLookupBudget : contactSyncBudget;
      if (!budget.allow(req.user.id)) {
        // The caller's own allowance, whatever they sent.
        const wait = budget.retryAfterMs(req.user.id);
        return res.status(429).json(refusalBody(res, wait, numbers.length === 1
          ? `You have looked up several numbers already. Try again ${waitPhrase(wait)}.`
          : `You have synced your contacts a few times already. Try again ${waitPhrase(wait)}.`));
      }

      // The server holds no key, which turns the feature off rather than making it reversible.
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

router.get('/status/:userId', async (req, res) => {
  try {
    const userId = parseInt(req.params.userId, 10);
    if (!Number.isInteger(userId) || userId <= 0 || userId > MAX_USER_ID) {
      return res.status(400).json({ error: 'Invalid user ID' });
    }
    // The answer an id with no row gets.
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

// Tests reset the process-wide budgets.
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
