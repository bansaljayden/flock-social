const express = require('express');
const { body, param, query, validationResult } = require('express-validator');
const pool = require('../config/database');
const { deliverFirstMessage } = require('../utils/firstMessage');
const { prepared } = require('../db/prepared');
const { authenticate } = require('../middleware/auth');
const { stripHtml } = require('../utils/sanitize');
const { rejectIfProfaneChat, rejectIfProfaneVenue, moderateImage, imageRejectionMessage } = require('../utils/moderation');
const { sanitizeVenueData, safeVenuePhotoUrl } = require('../utils/venuePayload');
const VENUE_REJECTED_MESSAGE = "That venue card couldn't be shared.";
const { isBlockedBetween, isBlockedOrBannedBetween, getInvisibleUserIds } = require('../utils/blocks');
const { hasDmRelationship, invalidateDmRelationshipCache, NOT_CONNECTED_MESSAGE } = require('../utils/relationships');
const { attachDmStatus, attachFlockStatus, flockRoster } = require('../utils/messageStatus');
// CHAT_IMAGE_MAX_BYTES is the ONE ceiling on a chat photo's data: URL, defined
// in sockets/handlers.js and imported (never re-declared) by everything that has
// to agree with it: server.js sizes the JSON body limit from it, the socket
// handler enforces it on the way in, and the two send routes below enforce it on
// the REST twin. IMAGE_TOO_LARGE_MESSAGE / IMAGE_FORMAT_MESSAGE come from the
// same place for the same reason — the user is shown these strings verbatim, and
// two transports refusing the same photo with two different sentences reads as
// two different products.
const {
  emitToFlockExcludingBlocked,
  // Who may see a reply's quote, the rule the socket send_message fan-out applies.
  replyCopies,
  // A copy with its quote cut out: what the sender is answered with when the
  // quote's audience could not be decided.
  quoteWithheld,
  // The sender's own name for a send, validated the way the socket twin
  // validates it and echoed only on the sender's copies. See readClientId.
  readClientId,
  ownEcho,
  // A retry of a send that was already stored is answered with its row.
  earlierSend,
  earlierCopy,
  // The live copy of a photo is its thumbnail, as in history. Shared with the
  // socket send paths so the two transports ship the same row.
  toLiveImageShape,
  CHAT_IMAGE_MAX_BYTES,
  sanitizeStoredImage,
  IMAGE_TOO_LARGE_MESSAGE,
  IMAGE_FORMAT_MESSAGE,
  markFlockDelivered,
  markFlockOpened,
  markDmDelivered,
  markDmOpened,
  flockReadPayload,
  // — the one signal the DELIVERY half of a receipt is allowed to assert on a send, and
  // never the OPENED half.
  deliveredToLiveSocket,
  // A DM's vote tally as one person is sent it: each option carries the deal that
  // person's venue page leads with, a drink deal only for a person known to be 21.
  dmVotesFor,
  // The tally itself, the socket vote's own statement: each option's voters by
  // name and by account id, in the same order.
  DM_VOTE_TALLY_SQL,
  // A reaction is one emoji, by the rule dm_react applies. The two add routes
  // below take it rather than a length, which let a word through.
  normalizeEmoji,
} = require('../sockets/handlers');
const { pushIfOfflineDebounced, pushBadgeSync } = require('../services/pushHelper');
// Shape before content — see validators/shape.js.
const { scalarOnly, freeText } = require('../validators/shape');

const router = express.Router();

router.use(authenticate);

// Every :id/:userId/:messageId param and the int cursors below are bounded to it so a
// too-large id is rejected before any query runs.
const INT4_MAX = 2147483647;

// Several routes below declared param()/body() chains and then never read the
// result, which made those chains decorative: `/api/dm/messages/abc/react`
// reached Postgres as NaN and came back a 500, and an unvalidated `emoji`
// (VARCHAR(10) in the schema) turned any long string into a 500 as well. This
// is the single gate they all call now.
const IMAGE_DATA_URL_PREFIX = /^data:image\/(png|jpe?g|gif|webp);base64,/;
const isChatImageUrl = (value) => value === '' || IMAGE_DATA_URL_PREFIX.test(value);

// Both send routes required `message_text` with isLength({ min: 1 }), so an
// image-only message was a 400 over REST while the socket transport accepted it
// (sockets/handlers.js send_message: `!message_text && message_type !== 'image'`
// is its whole test). These REST routes are the FALLBACK the socket client uses
// when its connection is down — so sending a photo failed exactly when the
// network was already struggling and the user was most likely to retry, and the
// same photo went through the moment the socket reconnected. A transport
// fallback that refuses what the primary accepts is not a fallback.
function messageBody(req) {
  const text = typeof req.body.message_text === 'string' ? req.body.message_text : '';
  const image = typeof req.body.image_url === 'string' ? req.body.image_url : null;
  return {
    text,
    image,
    // The optional small twin of `image`, meaningful only alongside one, and read here so
    // both transports and both message tables share one rule.
    thumb: image ? readImageThumb(req.body.thumb_url) : null,
    empty: !text && !image,
    tooLarge: image !== null && Buffer.byteLength(image, 'utf8') > CHAT_IMAGE_MAX_BYTES,
  };
}

// The full image stays stored for a future full-size viewer.
const THUMB_MAX_BYTES = 96 * 1024;
function readImageThumb(value) {
  if (typeof value !== 'string') return null;
  if (!/^data:image\//.test(value)) return null;
  if (Buffer.byteLength(value, 'utf8') > THUMB_MAX_BYTES) return null;
  return value;
}
const EMPTY_MESSAGE = 'Message is required';

function rejectInvalid(req, res) {
  const errors = validationResult(req);
  if (errors.isEmpty()) return false;
  res.status(400).json({ error: errors.array()[0].msg || 'Invalid request' });
  return true;
}

// Helper: check if user is a member of the flock
async function verifyFlockMember(flockId, userId) {
  const result = await pool.query(
    prepared('flock-member-gate', "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'"),
    [flockId, userId]
  );
  return result.rows.length > 0;
}

// — a pair question, asked as a pair.
async function counterpartyIsBanned(viewerId, otherUserId) {
  if (otherUserId === viewerId) return false;
  const result = await pool.query(
    'SELECT 1 FROM users WHERE id = $1 AND is_banned IS TRUE',
    [otherUserId]
  );
  return result.rows.length > 0;
}


/* SHARED pins, not the reference app's private save: anyone in the thread can pin, up to
   three, and everyone sees them. */
const MAX_PINS = 3;

/**
 * This flock's pins, in the order the bar pages through them.
 *
 * SAME THREE FILTERS AS THE REPLY QUOTE, and for the same reason: a pin is
 * another path to a message's words. Scoped to the flock, hidden and unsent
 * parents dropped so a pin cannot outlive what it points at, and blocked
 * senders dropped so a pin is not how a blocked member's line reaches the
 * person who blocked them. The CASCADE in 068 covers a DELETED message; these
 * cover a message that still exists and must not be shown to this reader.
 */
async function readFlockPinRows(flockId, invisibleArr) {
  const result = await pool.query(prepared('flock-pins',
    `SELECT p.id, p.message_id, p.pinned_by, p.created_at,
            m.message_text, m.message_type, m.sender_id,
            u.name AS sender_name
       FROM pinned_messages p
       JOIN messages m ON m.id = p.message_id
       LEFT JOIN users u ON u.id = m.sender_id
      WHERE p.flock_id = $1
        AND m.is_hidden IS NOT TRUE
        AND m.sender_deleted_at IS NULL
        AND (m.sender_id IS NULL OR NOT (m.sender_id = ANY($2::int[])))
      ORDER BY p.created_at ASC, p.id ASC`),
    [flockId, invisibleArr]
  );
  return result.rows;
}

/** One pin row as the bar draws it. */
function pinPayload(r) {
  return {
    id: r.message_id,
    messageId: r.message_id,
    text: r.message_text,
    messageType: r.message_type,
    senderId: r.sender_id,
    senderName: r.sender_name,
    pinnedBy: r.pinned_by,
  };
}

/** The list ONE reader is allowed to see, filtered in SQL by their own set. */
async function readFlockPins(flockId, invisibleArr) {
  return (await readFlockPinRows(flockId, invisibleArr)).map(pinPayload);
}

/**
 * Tell the room its pin list changed.
 *
 * FOUR STATEMENTS, WHATEVER THE FLOCK SIZE. This used to read the pin list and
 * the block list once PER MEMBER, inside the loop. getInvisibleUserIds is a
 * three-leg UNION and readFlockPins is a three-table join, so a full flock
 * (MAX_FLOCK_MEMBERSHIPS, routes/flocks.js, is 50 seats) paid 1 + 2x50 = 101
 * statements to publish at most three rows, because MAX_PINS is 3. Most of
 * that was the same work over and over: the UNION's third leg is every banned
 * account in the product, which does not vary by member at all, and the pin
 * join differs per member only by a filter on a column the projection already
 * returns. So the rows are read ONCE unfiltered, every block edge touching the
 * roster comes back in one statement, the banned set in one more, and each
 * member's copy is derived in memory. Four, counted honestly: the roster, the
 * pins, the block edges and the banned set. The pin and unpin routes each pay
 * two more before calling this, for the caller's own copy of the same two
 * reads, which is a duplicate worth removing separately and is not removed
 * here. Same read-once-and-replay shape
 * routes/venues.js invisibleSetsForFlock already uses to fan a vote out to this
 * very set of members.
 */
async function broadcastPins(req, flockId) {
  try {
    const io = req.app.get('io');
    if (!io) return;
    const members = await pool.query(
      "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted'",
      [flockId]
    );
    const memberIds = members.rows.map((m) => m.user_id);
    if (memberIds.length === 0) return;

    const [rows, blocks, banned] = await Promise.all([
      // Unfiltered on purpose: every member's copy is cut from these rows.
      readFlockPinRows(flockId, []),
      // Both directions at once — the two block legs of getInvisibleUserIds,
      // asked once for the whole roster instead of once per member.
      pool.query(
        'SELECT blocker_id, blocked_id FROM user_blocks WHERE blocker_id = ANY($1::int[]) OR blocked_id = ANY($1::int[])',
        [memberIds]
      ),
      // The leg that was identical for all fifty of them, served by the
      // idx_users_banned index migration 069 added for exactly this leg.
      pool.query('SELECT id FROM users WHERE is_banned IS TRUE'),
    ]);

    const invisibleBy = new Map(memberIds.map((id) => [id, new Set()]));
    for (const b of blocks.rows) {
      // An edge comes back when EITHER end is on the roster, so each end is
      // recorded only for the members this flock has to answer for.
      if (invisibleBy.has(b.blocker_id)) invisibleBy.get(b.blocker_id).add(b.blocked_id);
      if (invisibleBy.has(b.blocked_id)) invisibleBy.get(b.blocked_id).add(b.blocker_id);
    }
    for (const [memberId, invisible] of invisibleBy) {
      for (const b of banned.rows) {
        if (b.id !== memberId) invisible.add(b.id);
      }
    }

    for (const memberId of memberIds) {
      try {
        const invisible = invisibleBy.get(memberId);
        const pins = rows
          .filter((r) => r.sender_id == null || !invisible.has(r.sender_id))
          .map(pinPayload);
        io.to(`user:${memberId}`).emit('flock_pins_changed', { flockId, pins });
      } catch (perMember) {
        // One member's emit failing must not cost everybody else the update.
        console.error('Pin broadcast (member) error:', perMember.message);
      }
    }
  } catch (err) {
    console.error('Pin broadcast error:', err.message);
  }
}

/** What a refused pin says, for the person asking. */
async function pinLimitMessage(flockId, userId) {
  const plain = `Only ${MAX_PINS} messages can be pinned. Unpin one first.`;
  try {
    const { rows } = await pool.query(
      `SELECT EXISTS (SELECT 1 FROM user_blocks b
                       WHERE b.blocker_id = $2 AND b.blocked_id = m.sender_id) AS hidden_by_me,
              EXISTS (SELECT 1 FROM user_blocks b
                       WHERE b.blocker_id = m.sender_id AND b.blocked_id = $2) AS hidden_by_them
         FROM pinned_messages
         JOIN messages m ON m.id = pinned_messages.message_id
        WHERE pinned_messages.flock_id = $1
          AND m.is_hidden IS NOT TRUE
          AND m.sender_deleted_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM users su
             WHERE su.id = m.sender_id AND su.is_banned IS TRUE
          )`,
      [flockId, userId]
    );
    const mine = rows.filter((r) => r.hidden_by_me === true).length;
    const seen = rows.filter((r) => r.hidden_by_me !== true && r.hidden_by_them !== true).length;
    if (mine === 0) return plain;
    return `Only ${MAX_PINS} messages can be pinned, including ${mine === 1 ? 'one' : mine} you can't see. `
      + (seen > 0 ? 'Unpin one first, or ask someone else in the plan to.' : 'Ask someone else in the plan to unpin one.');
  } catch {
    return plain;
  }
}

// POST /api/flocks/:id/pins - pin a message
router.post('/flocks/:id/pins',
  authenticate,
  [
    param('id').isInt({ min: 1, max: INT4_MAX }),
    scalarOnly(body('message_id'), 'message').isInt({ min: 1, max: INT4_MAX }),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });

      const flockId = parseInt(req.params.id, 10);
      const messageId = parseInt(req.body.message_id, 10);

      if (!(await verifyFlockMember(flockId, req.user.id))) {
        return res.status(403).json({ error: 'You are not in this flock' });
      }

      // The message must live in THIS flock and still be readable.
      const target = await pool.query(
        `SELECT id FROM messages
          WHERE id = $1 AND flock_id = $2
            AND is_hidden IS NOT TRUE AND sender_deleted_at IS NULL`,
        [messageId, flockId]
      );
      if (target.rows.length === 0) {
        return res.status(404).json({ error: 'That message is no longer there to pin' });
      }

      /* THE COUNT AND THE INSERT ARE ONE TRANSACTION, UNDER THE FLOCK ROW
         LOCK, which is the same lock and the same reason DELETE /api/flocks/:id
         and POST /:id/leave take: "a guard in one autocommit statement and a
         write in another leaves a gap".
      */
      // Set when the bar is full.
      let full = false;
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT id FROM flocks WHERE id = $1 FOR UPDATE', [flockId]);
        // LIVE PINS ONLY. A pin whose message was unsent or taken down is
        // dropped by every read (readFlockPinRows), so nobody can see it to
        // unpin it, and counting it here left a flock stuck at "Only 3" with
        // two pins on screen and no way to clear the third. Unsend and the
        // moderator hide now delete the row as well; this is what keeps a
        // row left over from before that, or from a delete that failed, from
        // holding a seat.
        //
        // A BANNED SENDER'S PIN IS NOT LIVE EITHER. A ban hides nothing in
        // storage, but every member's invisible set carries every banned
        // account (utils/blocks.js getInvisibleUserIds), so every read drops
        // that pin and nobody is ever sent its id to unpin it. Counted, it
        // held a seat for the whole flock for good, and three of them closed
        // the bar. If the ban is lifted the pin shows again and the bar can
        // hold four until somebody unpins one, which is rare and recoverable;
        // a seat nobody can free is neither.
        const existing = await client.query(
          `SELECT COUNT(*)::int AS n FROM pinned_messages
            WHERE flock_id = $1
              AND pinned_messages.message_id <> $2
              AND EXISTS (SELECT 1 FROM messages m
                           WHERE m.id = pinned_messages.message_id
                             AND m.is_hidden IS NOT TRUE
                             AND m.sender_deleted_at IS NULL
                             AND NOT EXISTS (
                               SELECT 1 FROM users su
                                WHERE su.id = m.sender_id AND su.is_banned IS TRUE
                             ))`,
          [flockId, messageId]
        );
        if (existing.rows[0].n >= MAX_PINS) {
          full = true;
          await client.query('ROLLBACK').catch(() => {});
        } else {
          await client.query(
            `INSERT INTO pinned_messages (flock_id, message_id, pinned_by)
             VALUES ($1, $2, $3)
             ON CONFLICT (flock_id, message_id) DO NOTHING`,
            [flockId, messageId, req.user.id]
          );
          await client.query('COMMIT');
        }
      } catch (txErr) {
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }

      if (full) {
        return res.status(409).json({ error: await pinLimitMessage(flockId, req.user.id) });
      }

      const invisible = await getInvisibleUserIds(req.user.id);
      const pins = await readFlockPins(flockId, invisible);
      res.status(201).json({ pins });
      broadcastPins(req, flockId);
    } catch (err) {
      console.error('Pin message error:', err);
      res.status(500).json({ error: 'Server error' });
    }
  }
);

// DELETE /api/flocks/:id/pins/:messageId - unpin
router.delete('/flocks/:id/pins/:messageId',
  authenticate,
  [
    param('id').isInt({ min: 1, max: INT4_MAX }),
    param('messageId').isInt({ min: 1, max: INT4_MAX }),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });

      const flockId = parseInt(req.params.id, 10);
      const messageId = parseInt(req.params.messageId, 10);

      if (!(await verifyFlockMember(flockId, req.user.id))) {
        return res.status(403).json({ error: 'You are not in this flock' });
      }

      // Anyone in the flock can unpin, not only whoever pinned it.
      await pool.query(
        'DELETE FROM pinned_messages WHERE flock_id = $1 AND message_id = $2',
        [flockId, messageId]
      );

      const invisible = await getInvisibleUserIds(req.user.id);
      const pins = await readFlockPins(flockId, invisible);
      res.json({ pins });
      broadcastPins(req, flockId);
    } catch (err) {
      console.error('Unpin message error:', err);
      res.status(500).json({ error: 'Server error' });
    }
  }
);

// GET /api/flocks/:id/messages - Get messages for a flock (paginated)
router.get('/flocks/:id/messages',
  [
    param('id').isInt({ min: 1, max: INT4_MAX }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
    query('before').optional().isInt({ min: 1, max: INT4_MAX }), // message ID cursor for pagination
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const flockId = req.params.id;
      const limit = parseInt(req.query.limit) || 50;
      const before = req.query.before ? parseInt(req.query.before) : null;

      if (!(await verifyFlockMember(flockId, req.user.id))) {
        return res.status(403).json({ error: 'Not a member of this flock' });
      }

      const invisible = new Set(await getInvisibleUserIds(req.user.id));
      const invisibleArr = [...invisible];

      // Order by the CURSOR column (messages-reliability round).
      const messagesQuery = `
          -- Giant legacy base64 avatars would be repeated on every one of up to 100 rows; drop oversized ones instead of amplifying them (REVIEW-ROUND5)
          -- EVERY COLUMN NAMED, because m.* was one of them.
          -- The star already contained image_url, so Postgres detoasted and
          -- transmitted the whole base64 image for every row and node-postgres
          -- then dropped it in favour of the CASE below (last duplicate name
          -- wins). That saved the CLIENT's bandwidth and none of the database's:
          -- fifteen photos at ~800 KB is ~12 MB read, pulled over the pool and
          -- allocated on the heap, to deliver ~1.4 MB of thumbnails.
          -- __tests__/historyColumnCoverage.test.js derives this list from the
          -- schema and fails if a migration adds a column and this falls behind.
          SELECT m.id, m.flock_id, m.sender_id, m.message_text, m.message_type,
                 m.venue_data, m.created_at, m.is_hidden, m.thumb_url,
                 m.sender_deleted_at, m.reply_to_id, m.system_kind,
                 -- The reader's own rows carry the id their app gave the send
                 -- (migration 141), which is how a bubble still waiting for its
                 -- echo is tied to the row it became. Nobody else's row does.
                 CASE WHEN m.sender_id = $5 THEN m.client_id END AS client_id,
                 u.name AS sender_name, CASE WHEN LENGTH(u.profile_image_url) > 12000 THEN NULL ELSE u.profile_image_url END AS sender_image,
                 -- The bandwidth half of the thumbnail feature: when a row has
                 -- one, history ships ONLY the thumbnail (the app draws 260px
                 -- max and has no zoom viewer, so the full image was pure
                 -- re-download waste). It is the ONLY source of image_url now,
                 -- rather than an override of a column that was fetched anyway.
                 CASE WHEN m.thumb_url IS NOT NULL THEN NULL ELSE m.image_url END AS image_url
          FROM messages m
          LEFT JOIN users u ON u.id = m.sender_id
          WHERE m.flock_id = $1
            AND ($2::int IS NULL OR m.id < $2)
            AND m.is_hidden IS NOT TRUE
            AND m.sender_deleted_at IS NULL
            AND (m.sender_id IS NULL OR NOT (m.sender_id = ANY($4::int[])))
          ORDER BY m.id DESC
          LIMIT $3`;
      const params = [flockId, before, limit, invisibleArr, req.user.id];

      // Reactions, reply quotes, the receipt roster and the pins are four independent
      // reads, so they run at the same time instead of one after another.
      const messagesResult = await pool.query(messagesQuery, params);
      const messages = messagesResult.rows;

      const rosterRead = pool.query(
        prepared('flock-history-roster',
          `SELECT fm.user_id, u.name, fm.last_delivered_message_id, fm.last_opened_message_id,
                  fm.id AS seat_id
             FROM flock_members fm
             JOIN users u ON u.id = fm.user_id
            WHERE fm.flock_id = $1 AND fm.status = 'accepted'
              AND fm.user_id <> $2
              AND NOT (fm.user_id = ANY($3::int[]))`),
        [flockId, req.user.id, invisibleArr]
      ).then((r) => r.rows, (receiptErr) => {
        console.error('Flock receipt roster error:', receiptErr.message);
        return null;
      });
      const pinsRead = readFlockPins(flockId, invisibleArr).catch((pinErr) => {
        console.error('Flock pin read error:', pinErr.message);
        return [];
      });

      const replyIds = messages.filter((m) => m.reply_to_id).map((m) => m.reply_to_id);
      const [reactionRows, quoteRows, rosterRows, pins] = await Promise.all([
        messages.length > 0
          ? pool.query(
            prepared('flock-history-reactions',
              `SELECT er.message_id, er.emoji, er.user_id, u.name AS user_name
           FROM emoji_reactions er
           JOIN users u ON u.id = er.user_id
           WHERE er.message_id = ANY($1)`),
            [messages.map((m) => m.id)]
          ).then((r) => r.rows)
          : null,
        // The quoted parent for any reply on this page; see the note above
        // the loop that attaches it below.
        replyIds.length > 0
          ? pool.query(
            prepared('flock-history-quotes',
              `SELECT m.id, m.message_text, m.message_type, m.sender_id, u.name AS sender_name
               FROM messages m
               LEFT JOIN users u ON u.id = m.sender_id
              WHERE m.id = ANY($1) AND m.flock_id = $2
                AND m.is_hidden IS NOT TRUE AND m.sender_deleted_at IS NULL`),
            [replyIds, flockId]
          ).then((r) => r.rows, (quoteErr) => {
            // Same rule as the receipts block below: a decoration failing must
            // never cost the history read that is already owed.
            console.error('Flock reply hydrate error:', quoteErr.message);
            return null;
          })
          : null,
        rosterRead,
        pinsRead,
      ]);

      if (reactionRows) {
        // Group reactions by message ID — a blocked user's reaction on a third
        // member's message would otherwise still expose their name/activity.
        const reactionsByMessage = {};
        for (const r of reactionRows) {
          if (invisible.has(r.user_id)) continue;
          if (!reactionsByMessage[r.message_id]) {
            reactionsByMessage[r.message_id] = [];
          }
          reactionsByMessage[r.message_id].push(r);
        }

        for (const msg of messages) {
          msg.reactions = reactionsByMessage[msg.id] || [];
        }
      }

      // The quoted parent for any reply on this page, in one query.
      if (quoteRows) {
        const replyMap = {};
        for (const r of quoteRows) {
          if (r.sender_id != null && invisible.has(r.sender_id)) continue;
          replyMap[r.id] = {
            id: r.id,
            message_text: r.message_text,
            message_type: r.message_type,
            sender_id: r.sender_id,
            sender_name: r.sender_name,
          };
        }
        for (const msg of messages) {
          if (msg.reply_to_id && replyMap[msg.reply_to_id]) {
            msg.reply_to = replyMap[msg.reply_to_id];
          }
        }
      }

      // The roster is every OTHER accepted member with their two watermarks, filtered by
      // the same invisible set the history query above already used.
      let readers = [];
      if (rosterRows) {
        try {
          readers = flockRoster(rosterRows);
          attachFlockStatus(messages, req.user.id, readers);
        } catch (receiptErr) {
          console.error('Flock receipt roster error:', receiptErr.message);
        }
      }

      /* The pins ride with the history read rather than costing the client a second
         request, the same way the receipt roster above does. */

      // Return in chronological order
      res.json({ messages: messages.reverse(), readers, pins });

      // These rows just reached this person's device, which is what "Delivered" claims
      // and the whole of what it claims.
      if (!before && messages.length > 0) {
        try {
          const newest = Math.max(...messages.map((m) => Number(m.id) || 0));
          if (newest > 0) await markFlockDelivered(req.app.get('io'), flockId, req.user.id, req.user.name, newest);
        } catch (deliverErr) {
          console.error('Flock delivery receipt error:', deliverErr.message);
        }
      }
    } catch (err) {
      console.error('Get messages error:', err);
      res.status(500).json({ error: 'Failed to get messages' });
    }
  }
);

// POST /api/flocks/:id/messages - Send a message to a flock
router.post('/flocks/:id/messages',
  [
    // Every check on this route and on its DM twin names its message: one that does not
    // answers express-validator's "Invalid value", which the app prints as it is.
    param('id').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID'),
    // Optional here, and "must carry something" is enforced in the handler — see
    // messageBody above.
    freeText(body('message_text').optional({ values: 'null' }), 'message')
      .isLength({ max: 5000 }).withMessage('Message is too long (max 5000 characters)'),
    scalarOnly(body('message_type').optional({ values: 'null' }), 'message type').isIn(['text', 'venue_card', 'image']).withMessage('Invalid message type'),
    // venue_data is LEGITIMATELY an object, so it gets isObject() (which already
    // rejects an array) plus sanitizeVenueData, never a scalar guard.
    body('venue_data').optional({ values: 'null' }).isObject().withMessage('Invalid venue card'),
    scalarOnly(body('image_url').optional({ values: 'null' }), 'image')
      .custom(isChatImageUrl).withMessage(IMAGE_FORMAT_MESSAGE),
    // No format rejection for the thumb: readImageThumb drops anything
    // mis-shaped, because a bad thumbnail must never cost the message.
    scalarOnly(body('thumb_url').optional({ values: 'null' }), 'thumbnail'),
    // messages.reply_to_id is int4 (migration 066), and the DM twin's warning
    // further down this file applies here word for word: `[5]` passes isInt
    // and then reaches the query as an array. scalarOnly is what stops that.
    scalarOnly(body('reply_to_id').optional({ values: 'null' }), 'reply target').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid reply target'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const { text: message_text, image: image_url, thumb, empty, tooLarge } = messageBody(req);
      if (empty) return res.status(400).json({ error: EMPTY_MESSAGE });
      if (tooLarge) return res.status(400).json({ error: IMAGE_TOO_LARGE_MESSAGE });
      // Echo matching only, dropped rather than refused when it is not a
      // short safe token, exactly as the socket twin reads it.
      const clientId = readClientId(req.body.client_id);

      const flockId = req.params.id;

      if (!(await verifyFlockMember(flockId, req.user.id))) {
        return res.status(403).json({ error: 'Not a member of this flock' });
      }

      const { message_type, venue_data, reply_to_id } = req.body;

      // ALREADY STORED? A retry of a send whose answer was lost (earlierSend
      // in sockets/handlers.js). Answered with the row it stored, and nothing
      // below runs: no screening, no second row, no second delivery. 200, not
      // 201, because nothing was created.
      const earlier = await earlierSend('flock', req.user.id, clientId, flockId);
      if (earlier && earlier.row) {
        return res.status(200).json({ message: earlierCopy(earlier.row, req.user.name, clientId), repeat: true });
      }
      const storedClientId = earlier ? null : clientId;

      // UGC text filter (Apple 1.2) — reject objectionable content before storing.
      if (rejectIfProfaneChat(res, message_text)) return;

      // venue_data was stored verbatim — nested name/photo_url dodged
      // the text screen and rendered sender-controlled <img> URLs (tracking).
      const venueCheck = sanitizeVenueData(venue_data);
      if (!venueCheck.ok) {
        return res.status(400).json({ error: VENUE_REJECTED_MESSAGE });
      }

      // moderateImage inspects the actual bytes and refuses multi-frame files there, for
      // every upload path at once.
      if (image_url) {
        const verdict = await moderateImage(image_url, { userId: req.user.id });
        if (!verdict.allowed) {
          return res.status(400).json({ error: imageRejectionMessage(verdict), moderation: verdict.reason });
        }
      }
      // The thumb is client-derived, so it is moderated like the image it
      // claims to shrink; one that fails anything is dropped, never fatal.
      let safeThumb = null;
      if (thumb) {
        try {
          const thumbVerdict = await moderateImage(thumb, { userId: req.user.id });
          if (thumbVerdict.allowed) safeThumb = sanitizeStoredImage(thumb);
        } catch { /* no thumbnail, full image serves as before */ }
      }

      // The quoted message must live in THIS flock.
      let safeReplyId = null;
      if (reply_to_id) {
        const replyCheck = await pool.query(
          `SELECT id FROM messages
           WHERE id = $1 AND flock_id = $2
             AND is_hidden IS NOT TRUE AND sender_deleted_at IS NULL`,
          [reply_to_id, flockId]
        );
        if (replyCheck.rows.length === 0) {
          return res.status(400).json({ error: 'Invalid reply target' });
        }
        safeReplyId = reply_to_id;
      }

      // The sender is asked again after the screen, as send_message asks it.
      if (image_url) {
        const senderBan = await pool.query('SELECT 1 FROM users WHERE id = $1 AND is_banned IS TRUE', [req.user.id]);
        if (senderBan.rows.length > 0) {
          return res.status(403).json({ error: 'This account has been suspended for violating our community guidelines.' });
        }
      }

      const result = await pool.query(
        `INSERT INTO messages (flock_id, sender_id, message_text, message_type, venue_data, image_url, thumb_url, reply_to_id, client_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (sender_id, client_id) WHERE client_id IS NOT NULL DO NOTHING
         RETURNING *`,
        [
          flockId,
          req.user.id,
          message_text,
          message_type || 'text',
          venueCheck.data,
          // Stored with its MIME re-typed from the sniffed bytes and its EXIF
          // removed (see sanitizeStoredImage in sockets/handlers.js). The
          // declared prefix is a client claim, and the phone's GPS block is a
          // home address nobody meant to send.
          image_url ? sanitizeStoredImage(image_url) : null,
          safeThumb,
          safeReplyId,
          storedClientId,
        ]
      );
      // Nothing written: the same send arrived twice at once and its other copy stored
      // the row first (send_message says more).
      if (result.rows.length === 0) {
        const twin = await earlierSend('flock', req.user.id, clientId, flockId);
        if (twin && twin.row) {
          return res.status(200).json({ message: earlierCopy(twin.row, req.user.name, clientId), repeat: true });
        }
        return res.status(500).json({ error: 'Failed to send message' });
      }

      // The thumbnail, not the photo, on the answer and on every live copy
      // below (toLiveImageShape in sockets/handlers.js has the reasoning).
      const message = toLiveImageShape(result.rows[0]);
      message.sender_name = req.user.name;
      message.reactions = [];

      // The quoted row every other member's bubble reads, same shape the history read
      // builds below.
      let quotedRow = null;
      if (safeReplyId) {
        try {
          const quoted = await pool.query(
            `SELECT m.id, m.message_text, m.message_type, m.sender_id, u.name AS sender_name,
                    u.is_banned IS TRUE AS sender_banned
               FROM messages m
               LEFT JOIN users u ON u.id = m.sender_id
              WHERE m.id = $1`,
            [safeReplyId]
          );
          const q = quoted.rows[0];
          if (q) {
            message.reply_to = {
              id: q.id,
              message_text: q.message_text,
              message_type: q.message_type,
              sender_id: q.sender_id,
              sender_name: q.sender_name,
            };
            quotedRow = { sender_id: q.sender_id, sender_banned: q.sender_banned };
          }
        } catch (quoteErr) {
          console.error('Flock reply hydrate error:', quoteErr.message);
        }
      }

      // Who may see the quote, decided BEFORE the answer, because the sender is one of
      // the people it is decided for.
      let copyFor = null;
      try {
        copyFor = await replyCopies(message, quotedRow);
      } catch (audienceErr) {
        console.error('Flock reply audience error:', audienceErr.message);
      }

      // The send echo carries 'sent' and only the SENDER's copy does.
      const senderCopy = ownEcho(copyFor ? copyFor(req.user.id) : quoteWithheld(message), clientId, { status: 'sent' });
      res.status(201).json({ message: senderCopy });

      // Offline push, mirroring the socket send_message path in
      // sockets/handlers.js. The socket client falls back to THIS endpoint when
      // its connection is down — which is exactly when the recipient is likely
      // offline and a push matters most — so a REST send has to notify offline
      // members just like the socket send does. Same debounce key shape
      // ({ type: 'flock_message', flockId }) so a message that happens to go out
      // on both transports collapses into one notification rather than two.
      try {
        const io = req.app.get('io');
        // Delivering it blind would be the leak copyFor exists to close.
        if (io && copyFor) {
          const flockInfo = await pool.query('SELECT name FROM flocks WHERE id = $1', [flockId]);
          const flockName = flockInfo.rows[0]?.name || 'Flock';
          const [members, stillMember] = await Promise.all([
            pool.query(
              "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted' AND user_id != $2",
              [flockId, req.user.id]
            ),
            verifyFlockMember(flockId, req.user.id),
          ]);
          const invisible = new Set(await getInvisibleUserIds(req.user.id));
          // `invisible` is the SENDER's set: it decides who receives this row at all and
          // says nothing about the person a reply quotes.
          if (stillMember) io.to(`user:${req.user.id}`).emit('new_message', senderCopy);
          // An image-only message makes this the empty string, which is correct and
          // deliberate rather than an oversight.
          const preview = (message_text || '').substring(0, 100);
          await Promise.allSettled(
            members.rows
              .filter((m) => !invisible.has(m.user_id))
              .map((m) => {
                // Same room and same event name as sockets/handlers.js
                // send_message (`user:{id}`, never the flock room, so a member
                // who has not opened this chat still receives it), the same
                // per-member block filter, and the same row shape. The client
                // dedupes on message id, so a sender whose socket comes back
                // mid-request cannot end up with two bubbles.
                io.to(`user:${m.user_id}`).emit('new_message', copyFor(m.user_id));
                // senderId and messageId: see the socket twin.
                return pushIfOfflineDebounced(io, m.user_id,
                  `${req.user.name} in ${flockName}`,
                  preview,
                  { type: 'flock_message', flockId: String(flockId), senderId: String(req.user.id), messageId: String(message.id) }
                );
              })
          );

          // DELIVERY, on the way out.
          const online = members.rows
            .map((m) => m.user_id)
            .filter((id) => !invisible.has(id) && deliveredToLiveSocket(io, id));
          if (online.length > 0) {
            const moved = await pool.query(
              `UPDATE flock_members
                  SET last_delivered_message_id = $3
                WHERE flock_id = $1 AND user_id = ANY($2::int[]) AND status = 'accepted'
                  AND last_delivered_message_id < $3
                RETURNING user_id, last_delivered_message_id, last_opened_message_id, id AS seat_id`,
              [flockId, online, message.id]
            );
            for (const row of moved.rows) {
              io.to(`user:${req.user.id}`).emit('flock_read',
                flockReadPayload(flockId, row.user_id, null, row));
            }
          }
        }
      } catch (pushErr) {
        console.error('Flock message push error:', pushErr.message);
      }
    } catch (err) {
      console.error('Send message error:', err);
      res.status(500).json({ error: 'Failed to send message' });
    }
  }
);

router.get('/flocks/:id/messages/:messageId/image',
  [
    param('id').isInt({ min: 1, max: INT4_MAX }),
    param('messageId').isInt({ min: 1, max: INT4_MAX }),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }
      const flockId = req.params.id;
      if (!(await verifyFlockMember(flockId, req.user.id))) {
        return res.status(403).json({ error: 'Not a member of this flock' });
      }
      const invisible = await getInvisibleUserIds(req.user.id);
      const row = await pool.query(
        `SELECT image_url FROM messages
          WHERE id = $1 AND flock_id = $2 AND COALESCE(is_hidden, false) = false AND sender_deleted_at IS NULL
            AND (sender_id IS NULL OR NOT (sender_id = ANY($3::int[])))`,
        [req.params.messageId, flockId, invisible]
      );
      if (row.rows.length === 0 || !row.rows[0].image_url) {
        return res.status(404).json({ error: 'Photo not found' });
      }
      res.json({ image: row.rows[0].image_url });
    } catch (err) {
      console.error('Get full-size image error:', err);
      res.status(500).json({ error: 'Server error' });
    }
  }
);

router.get('/dm/messages/:id/image',
  [param('id').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid message ID')],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }
      const dm = await pool.query(
        `SELECT sender_id, receiver_id, image_url FROM direct_messages
          WHERE id = $1 AND COALESCE(is_hidden, false) = false AND sender_deleted_at IS NULL`,
        [req.params.id]
      );
      if (dm.rows.length === 0) return res.status(404).json({ error: 'Photo not found' });
      if (dm.rows[0].sender_id !== req.user.id && dm.rows[0].receiver_id !== req.user.id) {
        // 404, not 403: a stranger must not learn the message id exists.
        return res.status(404).json({ error: 'Photo not found' });
      }
      // The pair rules every other DM read in this file applies, and the one
      // read that was missing them. After a block, either way, GET /dm/:userId
      // answers an empty thread and reactions, votes and pins are refused, but
      // this route checked only that the caller was in the conversation, so the
      // blocked side could still pull the full resolution original of every
      // photo in it by message id, from a cached thread or by counting. A banned
      // counterpart's photos stayed readable here the same way while the thread
      // read hid them. Same 404 as a stranger gets, and the same rule the flock
      // twin above closed: a screen-level fix is not an access rule.
      const counterpart = dm.rows[0].sender_id === req.user.id ? dm.rows[0].receiver_id : dm.rows[0].sender_id;
      if (await isBlockedOrBannedBetween(req.user.id, counterpart)) {
        return res.status(404).json({ error: 'Photo not found' });
      }
      if (!dm.rows[0].image_url) return res.status(404).json({ error: 'Photo not found' });
      res.json({ image: dm.rows[0].image_url });
    } catch (err) {
      console.error('Get DM full-size image error:', err);
      res.status(500).json({ error: 'Server error' });
    }
  }
);

// UNSEND A sent message could never be taken back.
router.delete('/flocks/:id/messages/:messageId',
  [
    param('id').isInt({ min: 1, max: INT4_MAX }),
    param('messageId').isInt({ min: 1, max: INT4_MAX }),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }
      const flockId = parseInt(req.params.id);
      const result = await pool.query(
        `UPDATE messages SET sender_deleted_at = NOW()
          WHERE id = $1 AND flock_id = $2 AND sender_id = $3
            AND sender_deleted_at IS NULL
          RETURNING id`,
        [req.params.messageId, flockId, req.user.id]
      );
      if (result.rows.length === 0) return res.status(404).json({ error: 'Message not found' });
      // The row is retired with the message and the list goes out again.
      let unpinned = false;
      try {
        const pin = await pool.query(
          'DELETE FROM pinned_messages WHERE flock_id = $1 AND message_id = $2 RETURNING message_id',
          [flockId, result.rows[0].id]
        );
        unpinned = pin.rows.length > 0;
      } catch (pinErr) {
        console.error('Unsend unpin error:', pinErr.message);
      }
      const io = req.app.get('io');
      if (io) {
        emitToFlockExcludingBlocked(io, flockId, req.user.id, 'flock_message_unsent', {
          flockId, messageId: result.rows[0].id,
        }).catch((e) => console.error('unsend fan-out failed:', e.message));
        io.to(`user:${req.user.id}`).emit('flock_message_unsent', { flockId, messageId: result.rows[0].id });
      }
      res.json({ success: true });
      if (unpinned) broadcastPins(req, flockId);
    } catch (err) {
      console.error('Unsend flock message error:', err);
      res.status(500).json({ error: 'Server error' });
    }
  }
);

router.delete('/dm/messages/:id',
  [param('id').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid message ID')],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }
      const result = await pool.query(
        `UPDATE direct_messages SET sender_deleted_at = NOW()
          WHERE id = $1 AND sender_id = $2 AND sender_deleted_at IS NULL
          RETURNING id, receiver_id`,
        [req.params.id, req.user.id]
      );
      if (result.rows.length === 0) return res.status(404).json({ error: 'Message not found' });
      const io = req.app.get('io');
      if (io) {
        const payload = { messageId: result.rows[0].id, senderId: req.user.id };
        const receiverId = result.rows[0].receiver_id;
        // A block does not take a sender's words back out of their hands, so the UPDATE
        // above runs whatever the pair's state.
        let counterpartHears = false;
        try {
          counterpartHears = !(await isBlockedBetween(req.user.id, receiverId))
            && !(await counterpartyIsBanned(req.user.id, receiverId));
        } catch (audienceErr) {
          console.error('DM unsend audience check failed:', audienceErr.message);
        }
        if (counterpartHears) io.to(`user:${receiverId}`).emit('dm_message_unsent', payload);
        io.to(`user:${req.user.id}`).emit('dm_message_unsent', payload);
      }
      res.json({ success: true });
    } catch (err) {
      console.error('Unsend DM error:', err);
      res.status(500).json({ error: 'Server error' });
    }
  }
);

// Read cursor Flock chat's first read state (migration 056).
router.put('/flocks/:id/read',
  [
    param('id').isInt({ min: 1, max: INT4_MAX }),
    body('lastMessageId').isInt({ min: 1, max: INT4_MAX }),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }
      const result = await pool.query(
        `UPDATE flock_members
            SET last_read_message_id = GREATEST(COALESCE(last_read_message_id, 0), $3)
          WHERE flock_id = $1 AND user_id = $2
          RETURNING last_read_message_id`,
        [parseInt(req.params.id), req.user.id, parseInt(req.body.lastMessageId)]
      );
      if (result.rows.length === 0) return res.status(404).json({ error: 'Flock not found' });
      res.json({ success: true, lastReadMessageId: result.rows[0].last_read_message_id });
      // The icon badge is only ever written by the server, on a push.
      pushBadgeSync(req.user.id).catch(() => {});
    } catch (err) {
      console.error('Mark flock read error:', err);
      res.status(500).json({ error: 'Server error' });
    }
  }
);

// last_read_message_id (056, the PUT above) is the UNREAD BADGE.
router.put('/flocks/:id/opened',
  [
    param('id').isInt({ min: 1, max: INT4_MAX }),
    body('lastMessageId').isInt({ min: 1, max: INT4_MAX }),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }
      const flockId = parseInt(req.params.id);
      const row = await markFlockOpened(
        req.app.get('io'), flockId, req.user.id, req.user.name, parseInt(req.body.lastMessageId)
      );
      if (!row) return res.status(404).json({ error: 'Flock not found' });
      res.json({
        success: true,
        lastOpenedMessageId: row.last_opened_message_id,
        lastDeliveredMessageId: row.last_delivered_message_id,
      });
    } catch (err) {
      console.error('Mark flock opened error:', err);
      res.status(500).json({ error: 'Server error' });
    }
  }
);

router.put('/dm/:userId/opened',
  [
    param('userId').isInt({ min: 1, max: INT4_MAX }),
    body('lastMessageId').optional({ values: 'null' }).isInt({ min: 1, max: INT4_MAX }),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }
      const otherUserId = parseInt(req.params.userId);
      if (otherUserId === req.user.id) {
        return res.status(400).json({ error: 'Cannot receipt your own messages' });
      }
      if (await isBlockedBetween(req.user.id, otherUserId)) {
        return res.status(403).json({ error: 'You can no longer interact with this user.' });
      }
      // One pair query rather than the product's whole ban list — see
      // counterpartyIsBanned.
      if (await counterpartyIsBanned(req.user.id, otherUserId)) {
        return res.status(403).json({ error: 'You can no longer interact with this user.' });
      }
      const upTo = req.body.lastMessageId == null ? null : parseInt(req.body.lastMessageId);
      const opened = await markDmOpened(
        req.app.get('io'), req.user.id, otherUserId, upTo, { blockChecked: true }
      );
      // Idempotent: a repeat opens nothing and says so with an empty list rather than an
      // error.
      res.json({ success: true, openedMessageIds: opened });
    } catch (err) {
      console.error('Mark DM opened error:', err);
      res.status(500).json({ error: 'Server error' });
    }
  }
);

router.post('/messages/:id/react',
  [
    param('id').isInt({ min: 1, max: INT4_MAX }),
    scalarOnly(body('emoji'), 'emoji').trim().custom((v) => normalizeEmoji(v) !== null).withMessage('Emoji is required'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const messageId = req.params.id;
      const { emoji } = req.body;

      // Verify the message exists and user is in that flock.
      const msgResult = await pool.query(
        'SELECT flock_id FROM messages WHERE id = $1 AND is_hidden IS NOT TRUE AND sender_deleted_at IS NULL',
        [messageId]
      );
      if (msgResult.rows.length === 0) {
        return res.status(404).json({ error: 'Message not found' });
      }

      const flockId = msgResult.rows[0].flock_id;
      if (!(await verifyFlockMember(flockId, req.user.id))) {
        return res.status(404).json({ error: 'Message not found' });
      }

      const result = await pool.query(
        `INSERT INTO emoji_reactions (message_id, user_id, emoji)
         VALUES ($1, $2, $3)
         ON CONFLICT (message_id, user_id, emoji) DO NOTHING
         RETURNING *`,
        [messageId, req.user.id, emoji]
      );

      if (result.rows.length === 0) {
        return res.status(400).json({ error: 'Already reacted with this emoji', code: 'ALREADY_REACTED' });
      }

      // Notify flock members in real-time — block-aware fan-out, a room
      // broadcast would hand the reactor's identity to blocked members.
      const io = req.app.get('io');
      if (io) {
        emitToFlockExcludingBlocked(io, flockId, req.user.id, 'flock_reaction_added', {
          messageId: parseInt(messageId),
          emoji,
          userId: req.user.id,
          userName: req.user.name,
        }).catch(() => {});
        io.to(`user:${req.user.id}`).emit('flock_reaction_added', {
          messageId: parseInt(messageId),
          emoji,
          userId: req.user.id,
          userName: req.user.name,
        });
      }

      res.status(201).json({ reaction: result.rows[0] });
    } catch (err) {
      console.error('Add reaction error:', err);
      res.status(500).json({ error: 'Failed to add reaction' });
    }
  }
);

// DELETE /api/messages/:id/react/:emoji - Remove emoji reaction
router.delete('/messages/:id/react/:emoji',
  [param('id').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid message ID')],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;
      const messageId = req.params.id;
      // Bounded before it reaches a VARCHAR(10) column (schema 000_bootstrap), in code
      // points as the column counts them.
      const emoji = Array.from(req.params.emoji).slice(0, 10).join('');

      // Get flock_id for socket notification
      const msgResult = await pool.query('SELECT flock_id FROM messages WHERE id = $1', [messageId]);
      const flockId = msgResult.rows[0]?.flock_id;

      const result = await pool.query(
        'DELETE FROM emoji_reactions WHERE message_id = $1 AND user_id = $2 AND emoji = $3 RETURNING *',
        [messageId, req.user.id, emoji]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Reaction not found' });
      }

      // Notify flock members — block-aware fan-out (see the add path).
      if (flockId) {
        const io = req.app.get('io');
        if (io) {
          emitToFlockExcludingBlocked(io, flockId, req.user.id, 'flock_reaction_removed', {
            messageId: parseInt(messageId),
            emoji,
            userId: req.user.id,
          }).catch(() => {});
          io.to(`user:${req.user.id}`).emit('flock_reaction_removed', {
            messageId: parseInt(messageId),
            emoji,
            userId: req.user.id,
          });
        }
      }

      res.json({ message: 'Reaction removed' });
    } catch (err) {
      console.error('Remove reaction error:', err);
      res.status(500).json({ error: 'Failed to remove reaction' });
    }
  }
);

// --- Direct Messages ---

// The DM list is the inbox: newest conversations first, and nobody scrolls to the
// four-hundredth one.
const DM_CONVERSATION_LIMIT = 200;

// GET /api/dm - List all DM conversations (latest message per user)
router.get('/dm', async (req, res) => {
  try {
    // A user with 10,000 messages and a 12KB avatar on the other side made Postgres sort
    // ~120MB to return twenty rows.
    const invisible = await getInvisibleUserIds(req.user.id);

    // A declined request is listed with the pending ones, as on GET
    // /api/friends/outgoing, and for its reason.
    let waiting;
    let waitingMore = false;
    try {
      const held = await pool.query(
        `SELECT u.id AS user_id, u.name,
                CASE WHEN LENGTH(u.profile_image_url) > 12000 THEN NULL ELSE u.profile_image_url END AS image,
                f.first_message, f.first_message_client_id, f.first_message_at, yes.ok AS friends
           FROM friendships f
           JOIN users u ON u.id = CASE WHEN f.requester_id = $1 THEN f.addressee_id ELSE f.requester_id END
          CROSS JOIN LATERAL (SELECT EXISTS (
                  SELECT 1 FROM friendships y WHERE y.status = 'accepted'
                     AND ((y.requester_id = $1 AND y.addressee_id = u.id) OR (y.requester_id = u.id AND y.addressee_id = $1))) AS ok) yes
          WHERE (f.requester_id = $1 OR f.addressee_id = $1)
            AND f.first_message IS NOT NULL
            AND (yes.ok OR (f.requester_id = $1 AND f.status IN ('pending', 'declined')))
            AND COALESCE(u.is_banned, FALSE) = FALSE
            AND NOT (u.id = ANY($2::int[]))
          ORDER BY yes.ok DESC, f.first_message_at DESC
          LIMIT $3`,
        [req.user.id, invisible, DM_CONVERSATION_LIMIT + 1]
      );
      // Finished here, whoever of the two looks first, and before the conversations are
      // read, so this answer has it.
      const left = held.rows.filter((w) => w.friends);
      for (const w of left) await deliverFirstMessage(req.app.get('io'), req.user.id, w.user_id);
      // Not every one is named below: the app must not read a missing one as gone.
      waitingMore = held.rows.length > DM_CONVERSATION_LIMIT || left.length > 0;
      waiting = held.rows.filter((w) => !w.friends).slice(0, DM_CONVERSATION_LIMIT).map((w) => ({
        userId: w.user_id,
        name: w.name,
        image: w.image,
        message: w.first_message,
        clientId: w.first_message_client_id,
        sentAt: w.first_message_at,
      }));
    } catch (heldErr) {
      console.error('DM list: the waiting first messages were not read:', heldErr.message);
    }

    const result = await pool.query(
      // Plain subqueries are never fenced on any version, and this query has to be right
      // on whatever Railway is running.
      `SELECT l.*, u.name AS other_name,
              CASE WHEN LENGTH(u.profile_image_url) > 12000 THEN NULL ELSE u.profile_image_url END AS other_image
       FROM (
         SELECT DISTINCT ON (other_id) *
         FROM (
           -- A PREVIEW, NOT THE BODY. This row exists to draw one ellipsized
           -- line. A DM is capped at 5,000 characters on both transports (the
           -- isLength on the send route below, and the socket twin), the
           -- collapse above keeps one row per partner, DM_CONVERSATION_LIMIT is
           -- 200, and the outer SELECT l.* forwards whatever is selected
           -- here — so one response could carry 200 full bodies, about a
           -- megabyte, read, detoasted, sorted and serialised to fill rows
           -- the inbox renders
           -- with overflow hidden, text-overflow ellipsis and white-space
           -- nowrap. Everything past the first line was thrown away by CSS.
           -- Nothing else reads the field: the FULL body comes from the thread
           -- read (GET /api/dm/:userId), and a thread already loaded in the
           -- client derives its preview from those messages instead. 160
           -- characters is past what any phone width fits on that one line, so
           -- unlike the report queue in routes/admin.js this needs no "was it
           -- clipped" flag beside it; there is nothing the row could do with one.
           SELECT dm.id, LEFT(dm.message_text, 160) AS message_text, dm.created_at, dm.read_status, dm.sender_id,
                  CASE WHEN dm.sender_id = $1 THEN dm.receiver_id ELSE dm.sender_id END AS other_id
           FROM direct_messages dm
           WHERE (dm.sender_id = $1 OR dm.receiver_id = $1)
             AND COALESCE(dm.is_hidden, false) = false AND dm.sender_deleted_at IS NULL
         ) mine
         WHERE NOT (other_id = ANY($2::int[]))
         ORDER BY other_id, created_at DESC, id DESC
       ) l
       JOIN users u ON u.id = l.other_id
       ORDER BY l.created_at DESC, l.id DESC
       LIMIT $3`,
      [req.user.id, invisible, DM_CONVERSATION_LIMIT]
    );

    const partnerIds = result.rows.map((r) => r.other_id);

    // Get unread counts per conversation.
    let unreadMap = {};
    if (partnerIds.length > 0) {
      const unreadResult = await pool.query(
        `SELECT sender_id, COUNT(*)::int AS unread_count
         FROM direct_messages
         WHERE receiver_id = $1 AND read_status = FALSE
           AND COALESCE(is_hidden, false) = false AND sender_deleted_at IS NULL
           AND sender_id = ANY($2::int[])
         GROUP BY sender_id`,
        [req.user.id, partnerIds]
      );
      unreadResult.rows.forEach(r => { unreadMap[r.sender_id] = parseInt(r.unread_count); });
    }

    // Already ordered newest-first by the query; the JS sort it used to need is
    // gone with the DISTINCT ON ordering that forced it.
    const conversations = result.rows.map(r => ({
      userId: r.other_id,
      name: r.other_name,
      image: r.other_image,
      lastMessage: r.message_text,
      lastMessageTime: r.created_at,
      lastMessageIsYou: r.sender_id === req.user.id,
      unread: unreadMap[r.other_id] || 0,
    }));

    // Accepted between the two reads: it is in the conversation, and only there.
    if (waiting) waiting = waiting.filter((w) => !conversations.some((c) => c.userId === w.userId));

    res.json({ conversations, ...(waiting ? { waiting, ...(waitingMore ? { waitingMore } : {}) } : {}) });
  } catch (err) {
    console.error('Get DM conversations error:', err);
    res.status(500).json({ error: 'Failed to get conversations' });
  }
});

// GET /api/dm/:userId - Get DM conversation with a user (paginated)
router.get('/dm/:userId',
  [
    param('userId').isInt({ min: 1, max: INT4_MAX }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
    query('before').optional().isInt({ min: 1, max: INT4_MAX }),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }
      const otherUserId = parseInt(req.params.userId);
      const limit = Math.min(parseInt(req.query.limit) || 50, 100);
      const before = req.query.before ? parseInt(req.query.before) : null;

      // A refusal outranks an error. Asked one after the other, a blocked pair
      // was answered by the block check and the ban read never ran, so a ban
      // read that fails must not turn that pair's answer into a 500. The
      // thread is hidden if EITHER gate that answered says so, and a failed
      // read fails the request only when no gate refused.
      const gates = await Promise.allSettled([
        isBlockedBetween(req.user.id, otherUserId),
        counterpartyIsBanned(req.user.id, otherUserId),
      ]);
      if (gates.some((g) => g.status === 'fulfilled' && g.value)) {
        return res.json({ messages: [], blocked: true });
      }
      const gateFailure = gates.find((g) => g.status === 'rejected');
      if (gateFailure) throw gateFailure.reason;

      const dmQuery = `
          -- Giant legacy base64 avatars would be repeated on every one of up to 100 rows; drop oversized ones instead of amplifying them (REVIEW-ROUND5)
          -- Named for the same reason as the flock history above: dm.*
          -- carried image_url, so the full base64 was read and transmitted for
          -- every row before being discarded in JS.
          SELECT dm.id, dm.sender_id, dm.receiver_id, dm.message_text, dm.message_type,
                 dm.venue_data, dm.reply_to_id, dm.read_status, dm.created_at,
                 dm.delivered_at, dm.opened_at, dm.is_hidden, dm.thumb_url,
                 dm.sender_deleted_at,
                 -- On the reader's own rows only, as in the flock history.
                 CASE WHEN dm.sender_id = $1 THEN dm.client_id END AS client_id,
                 u.name AS sender_name, CASE WHEN LENGTH(u.profile_image_url) > 12000 THEN NULL ELSE u.profile_image_url END AS sender_image,
                 -- Same rule as the flock history: a row with a thumbnail ships
                 -- only the thumbnail, and this is now its only source.
                 CASE WHEN dm.thumb_url IS NOT NULL THEN NULL ELSE dm.image_url END AS image_url
          FROM (
            -- ONE DIRECTION AT A TIME (2026-09-30). The two directions of a
            -- conversation joined by OR cannot be read newest-first off one
            -- index, so Postgres read the whole thread and sorted it to hand
            -- back one page: 1.1 to 3.6 ms and up to 7,465 buffers for a
            -- 2,000-message thread whose rows sit among other conversations'
            -- (local benchmark, scratch dm-bench.cjs; the plan it picked
            -- varied). Each half below walks its own (sender_id, receiver_id,
            -- id DESC) index and stops at the page size, and the newest page of
            -- the thread is the newest page of the two halves' pages: 0.95 ms
            -- and 503 buffers for the same thread, 0.13 ms against 0.22 for a
            -- 200-message one, the same for a short one. The halves carry the
            -- columns themselves; reading ids first and joining back to the
            -- table cost more than it saved. The $1 <> $2 test keeps a thread
            -- with yourself, where both halves are the same rows, to one copy
            -- of each. The users join comes after the page and drops nothing
            -- on the way: sender_id is ON DELETE CASCADE.
            (SELECT id, sender_id, receiver_id, message_text, message_type, venue_data,
                    reply_to_id, read_status, created_at, delivered_at, opened_at,
                    is_hidden, thumb_url, sender_deleted_at, image_url, client_id
               FROM direct_messages
              WHERE sender_id = $1 AND receiver_id = $2
                AND COALESCE(is_hidden, false) = false AND sender_deleted_at IS NULL
                AND ($3::int IS NULL OR id < $3)
              ORDER BY id DESC LIMIT $4)
            UNION ALL
            (SELECT id, sender_id, receiver_id, message_text, message_type, venue_data,
                    reply_to_id, read_status, created_at, delivered_at, opened_at,
                    is_hidden, thumb_url, sender_deleted_at, image_url, client_id
               FROM direct_messages
              WHERE sender_id = $2 AND receiver_id = $1 AND $1 <> $2
                AND COALESCE(is_hidden, false) = false AND sender_deleted_at IS NULL
                AND ($3::int IS NULL OR id < $3)
              ORDER BY id DESC LIMIT $4)
            ORDER BY id DESC
            LIMIT $4
          ) dm
          JOIN users u ON u.id = dm.sender_id
          ORDER BY dm.id DESC`;
      const params = [req.user.id, otherUserId, before, limit];

      const result = await pool.query(dmQuery, params);
      // Exclude moderator-hidden DMs (A6 takedown).
      const messages = result.rows.filter((m) => !m.is_hidden);

      // Reactions and reply quotes both need only this page, so they go out together.
      const replyIds = messages.filter(m => m.reply_to_id).map(m => m.reply_to_id);
      const [reactionsResult, replyResult] = await Promise.all([
        messages.length > 0
          ? pool.query(
            `SELECT dr.dm_id, dr.emoji, dr.user_id, u.name AS user_name
           FROM dm_emoji_reactions dr
           JOIN users u ON u.id = dr.user_id
           WHERE dr.dm_id = ANY($1)`,
            [messages.map((m) => m.id)]
          )
          : null,
        replyIds.length > 0
          ? pool.query(
            `SELECT dm.id, dm.message_text, dm.sender_id, u.name AS sender_name
           FROM direct_messages dm JOIN users u ON u.id = dm.sender_id
           WHERE dm.id = ANY($1)
             AND COALESCE(dm.is_hidden, false) = false AND dm.sender_deleted_at IS NULL
             AND ((dm.sender_id = $2 AND dm.receiver_id = $3) OR (dm.sender_id = $3 AND dm.receiver_id = $2))`,
            [replyIds, req.user.id, otherUserId]
          )
          : null,
      ]);

      if (reactionsResult) {
        const reactionsByDm = {};
        for (const r of reactionsResult.rows) {
          if (!reactionsByDm[r.dm_id]) reactionsByDm[r.dm_id] = [];
          reactionsByDm[r.dm_id].push(r);
        }
        for (const msg of messages) {
          msg.reactions = reactionsByDm[msg.id] || [];
        }
      }

      // Attach the quoted parent to each reply on this page.
      if (replyResult) {
        const replyMap = {};
        replyResult.rows.forEach(r => { replyMap[r.id] = r; });
        for (const msg of messages) {
          if (msg.reply_to_id && replyMap[msg.reply_to_id]) {
            msg.reply_to = replyMap[msg.reply_to_id];
          }
        }
      }

      // A receipt belongs to the person who sent the message.
      attachDmStatus(messages, req.user.id);

      // Mark unread messages from the other user as read
      await pool.query(
        `UPDATE direct_messages SET read_status = TRUE
         WHERE sender_id = $1 AND receiver_id = $2 AND read_status = FALSE`,
        [otherUserId, req.user.id]
      );

      res.json({ messages: messages.reverse() });
      // Best effort, after the response, never fails a read.
      pushBadgeSync(req.user.id).catch(() => {});

      // DELIVERY, and deliberately not opening. This client just pulled the
      // thread, so the bytes reached a device and "Delivered" is true. Whether
      // anyone LOOKED is a different fact with a different door
      // (PUT /dm/:userId/opened): a history read fires on reconnect, on a
      // background catch-up and on a scroll to the top, and calling any of
      // those "Opened" is the lie StatusLine refuses to draw.
      markDmDelivered(req.app.get('io'), req.user.id, otherUserId, null, { blockChecked: true })
        .catch((e) => console.error('DM delivery receipt error:', e.message));
    } catch (err) {
      console.error('Get DMs error:', err);
      res.status(500).json({ error: 'Failed to get messages' });
    }
  }
);

// POST /api/dm/:userId - Send a DM (supports text, venue_card, image)
router.post('/dm/:userId',
  [
    param('userId').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid user ID'),
    // Same shape rules as the flock-message twin above, for the same reasons.
    freeText(body('message_text').optional({ values: 'null' }), 'message')
      .isLength({ max: 5000 }).withMessage('Message is too long (max 5000 characters)'),
    scalarOnly(body('message_type').optional({ values: 'null' }), 'message type').isIn(['text', 'venue_card', 'image']).withMessage('Invalid message type'),
    body('venue_data').optional({ values: 'null' }).isObject().withMessage('Invalid venue card'),
    // data: URLs only — a sender-controlled https image is a tracking pixel
    // aimed at every recipient; the socket path already refuses them.
    scalarOnly(body('image_url').optional({ values: 'null' }), 'image')
      .custom(isChatImageUrl).withMessage(IMAGE_FORMAT_MESSAGE),
    scalarOnly(body('thumb_url').optional({ values: 'null' }), 'thumbnail'),
    scalarOnly(body('reply_to_id').optional({ values: 'null' }), 'reply target').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid reply target'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      // Same "text or an image" rule as the flock-message twin, and in the same place —
      // before any query.
      const { text: message_text, image: image_url, thumb, empty, tooLarge } = messageBody(req);
      if (empty) return res.status(400).json({ error: EMPTY_MESSAGE });
      // Same free-before-billed ordering as the flock twin above, and the same
      // ceiling the socket's send_dm enforces.
      if (tooLarge) return res.status(400).json({ error: IMAGE_TOO_LARGE_MESSAGE });
      // Echo matching only; see the flock twin above and readClientId.
      const clientId = readClientId(req.body.client_id);

      const receiverId = parseInt(req.params.userId);
      if (receiverId === req.user.id) {
        return res.status(400).json({ error: 'Cannot send a DM to yourself' });
      }

      // Mutual block: if either user blocked the other, no DMs in either direction.
      if (await isBlockedBetween(req.user.id, receiverId)) {
        return res.status(403).json({ error: 'You can no longer message this user.' });
      }

      if (!(await hasDmRelationship(req.user.id, receiverId))) {
        return res.status(403).json({ error: NOT_CONNECTED_MESSAGE });
      }

      const { message_type, venue_data, reply_to_id } = req.body;

      // ALREADY STORED? As the flock twin above asks, after the block and
      // relationship checks so a closed thread still answers as closed.
      const earlier = await earlierSend('dm', req.user.id, clientId, receiverId);
      if (earlier && earlier.row) {
        return res.status(200).json({ message: earlierCopy(earlier.row, req.user.name, clientId), repeat: true });
      }
      const storedClientId = earlier ? null : clientId;

      // UGC text filter (Apple 1.2) — reject objectionable content before storing.
      if (rejectIfProfaneChat(res, message_text)) return;

      // Same venue-card sanitizing as flock messages.
      const venueCheck = sanitizeVenueData(venue_data);
      if (!venueCheck.ok) {
        return res.status(400).json({ error: VENUE_REJECTED_MESSAGE });
      }

      // SECURITY: a reply may only reference a message from THIS conversation
      // (same invariant as the socket path — see sockets/handlers.js).
      let safeReplyId = null;
      if (reply_to_id) {
        const replyCheck = await pool.query(
          `SELECT id FROM direct_messages
           WHERE id = $1
             AND COALESCE(is_hidden, false) = false AND sender_deleted_at IS NULL
             AND ((sender_id = $2 AND receiver_id = $3) OR (sender_id = $3 AND receiver_id = $2))`,
          [reply_to_id, req.user.id, receiverId]
        );
        if (replyCheck.rows.length === 0) {
          return res.status(400).json({ error: 'Invalid reply target' });
        }
        safeReplyId = reply_to_id;
      }

      // Image moderation on the REST transport too (same as flock messages),
      // including the byte-level multi-frame gate — and metered by the same
      // per-account billed-image limiter in server.js. See the note there.
      if (image_url) {
        const verdict = await moderateImage(image_url, { userId: req.user.id });
        if (!verdict.allowed) {
          return res.status(400).json({ error: imageRejectionMessage(verdict), moderation: verdict.reason });
        }
      }
      // Same thumb rule as the flock twin: moderated like the image, dropped
      // on any failure, never fatal to the send.
      let safeThumb = null;
      if (thumb) {
        try {
          const thumbVerdict = await moderateImage(thumb, { userId: req.user.id });
          if (thumbVerdict.allowed) safeThumb = sanitizeStoredImage(thumb);
        } catch { /* no thumbnail, full image serves as before */ }
      }

      if ((image_url || thumb) && await isBlockedOrBannedBetween(req.user.id, receiverId)) {
        return res.status(403).json({ error: 'You can no longer message this user.' });
      }

      const result = await pool.query(
        `INSERT INTO direct_messages (sender_id, receiver_id, message_text, message_type, venue_data, image_url, reply_to_id, thumb_url, client_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (sender_id, client_id) WHERE client_id IS NOT NULL DO NOTHING
         RETURNING *`,
        [req.user.id, receiverId, message_text, message_type || 'text', venueCheck.data,
          // Same re-typing as the flock twin above and both socket paths.
          image_url ? sanitizeStoredImage(image_url) : null,
          safeReplyId,
          safeThumb,
          storedClientId]
      );
      // Nothing written: the same send twice at once, as on the flock twin.
      if (result.rows.length === 0) {
        const twin = await earlierSend('dm', req.user.id, clientId, receiverId);
        if (twin && twin.row) {
          return res.status(200).json({ message: earlierCopy(twin.row, req.user.name, clientId), repeat: true });
        }
        return res.status(500).json({ error: 'Failed to send message' });
      }

      // The thumbnail, not the photo, on the answer and on both live copies
      // below, as on the flock twin above.
      const message = toLiveImageShape(result.rows[0]);
      message.sender_name = req.user.name;
      message.reactions = [];
      // The quoted row the recipient's bubble reads, same shape as the socket twin's
      // `msg.reply_to`.
      if (safeReplyId) {
        try {
          const quoted = await pool.query(
            `SELECT dm.id, dm.message_text, dm.sender_id, u.name AS sender_name
             FROM direct_messages dm JOIN users u ON u.id = dm.sender_id
             WHERE dm.id = $1`,
            [safeReplyId]
          );
          if (quoted.rows[0]) message.reply_to = quoted.rows[0];
        } catch (quoteErr) {
          console.error('DM reply hydrate error:', quoteErr.message);
        }
      }

      // This row IS the relationship (utils/relationships.js counts one stored DM), so
      // the cached "not connected" from a moment ago is now wrong.
      invalidateDmRelationshipCache(req.user.id, receiverId);

      // Same rule as the flock twin: the send echo carries 'sent', the recipient's copy
      // carries no status at all.
      const senderCopy = ownEcho(message, clientId, { status: 'sent' });
      res.status(201).json({ message: senderCopy });

      // Offline push, mirroring the socket send_dm path in sockets/handlers.js.
      try {
        const io = req.app.get('io');
        if (io) {
          // Same room and event name as sockets/handlers.js send_dm; the client
          // dedupes on message id.
          io.to(`user:${receiverId}`).emit('new_dm', message);
          // The client dedupes on id.
          io.to(`user:${req.user.id}`).emit('new_dm', senderCopy);
          // The dm_delivered receipt that follows lands on the sender's room AFTER their
          // own new_dm echo, which is the order the client needs to have a row to attach
          // it to.
          if (deliveredToLiveSocket(io, receiverId)) {
            await markDmDelivered(io, receiverId, req.user.id, message.id, { blockChecked: true })
              .catch((e) => console.error('DM delivery receipt error:', e.message));
          }
          const preview = (message_text || '').substring(0, 100);
          await pushIfOfflineDebounced(io, receiverId,
            req.user.name,
            preview,
            { type: 'dm_message', senderId: String(req.user.id), dmId: String(message.id) }
          );
        }
      } catch (pushErr) {
        console.error('DM push error:', pushErr.message);
      }
    } catch (err) {
      console.error('Send DM error:', err);
      res.status(500).json({ error: 'Failed to send message' });
    }
  }
);

// Helper: canonical DM pair key (always smaller ID first)
function dmPairKey(a, b) {
  return a < b ? { user1: a, user2: b } : { user1: b, user2: a };
}

// POST /api/dm/messages/:id/react - Add reaction to a DM
router.post('/dm/messages/:id/react',
  [
    param('id').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid message ID'),
    // One emoji, the rule the flock twin above and dm_react apply.
    body('emoji').isString().withMessage('Emoji is required')
      .trim().custom((v) => normalizeEmoji(v) !== null).withMessage('Emoji is required'),
  ],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;
      const dmId = parseInt(req.params.id);
      const { emoji } = req.body;

      // Verify DM exists and user is sender or receiver. Hidden DMs are not
      // reactable, for the same reason as flock messages above: a takedown ends
      // the message, and reacting is the one interaction left that could still
      // reach across it.
      const dm = await pool.query(
        `SELECT sender_id, receiver_id FROM direct_messages
         WHERE id = $1 AND COALESCE(is_hidden, false) = false AND sender_deleted_at IS NULL`,
        [dmId]
      );
      if (dm.rows.length === 0) return res.status(404).json({ error: 'Message not found' });
      if (dm.rows[0].sender_id !== req.user.id && dm.rows[0].receiver_id !== req.user.id) {
        // DM ids are serial, and a 403 here confirmed "message 91824 exists, between two
        // other people" for every id an outsider cared to try.
        return res.status(404).json({ error: 'Message not found' });
      }
      const counterpart = dm.rows[0].sender_id === req.user.id ? dm.rows[0].receiver_id : dm.rows[0].sender_id;
      if (await isBlockedBetween(req.user.id, counterpart)) {
        return res.status(403).json({ error: 'You can no longer interact with this user.' });
      }
      if (await counterpartyIsBanned(req.user.id, counterpart)) {
        return res.status(403).json({ error: 'You can no longer interact with this user.' });
      }

      const result = await pool.query(
        `INSERT INTO dm_emoji_reactions (dm_id, user_id, emoji) VALUES ($1, $2, $3) ON CONFLICT (dm_id, user_id, emoji) DO NOTHING RETURNING *`,
        [dmId, req.user.id, emoji]
      );
      if (result.rows.length === 0) return res.status(400).json({ error: 'Already reacted' });
      // The socket path (sockets/handlers.js dm_react) tells both sides live;
      // this route told nobody, so a reaction that arrived here, which is the
      // client's fallback when its socket is down, stayed invisible to the
      // other person until a reload. Same payload as the socket path.
      const io = req.app.get('io');
      if (io) {
        const payload = { dmId, emoji, userId: req.user.id, userName: req.user.name };
        io.to(`user:${counterpart}`).emit('dm_reaction_added', payload);
        io.to(`user:${req.user.id}`).emit('dm_reaction_added', payload);
      }
      res.status(201).json({ reaction: result.rows[0] });
    } catch (err) {
      console.error('DM react error:', err);
      res.status(500).json({ error: 'Failed to add reaction' });
    }
  }
);

// DELETE /api/dm/messages/:id/react/:emoji - Remove DM reaction
router.delete('/dm/messages/:id/react/:emoji', [param('id').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid message ID')], async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;
    const dmId = parseInt(req.params.id);
    // Express decodes the param once; see the flock twin above.
    const emoji = Array.from(req.params.emoji).slice(0, 10).join('');
    const notFound = () => res.status(404).json({ error: 'Reaction not found' });
    const dm = await pool.query('SELECT sender_id, receiver_id FROM direct_messages WHERE id = $1', [dmId]);
    if (dm.rows.length === 0) return notFound();
    if (dm.rows[0].sender_id !== req.user.id && dm.rows[0].receiver_id !== req.user.id) return notFound();
    const counterpart = dm.rows[0].sender_id === req.user.id ? dm.rows[0].receiver_id : dm.rows[0].sender_id;
    // Blocks end ALL interaction with the shared conversation, removals included.
    if (await isBlockedBetween(req.user.id, counterpart)) {
      return res.status(403).json({ error: 'You can no longer interact with this user.' });
    }
    const result = await pool.query(
      'DELETE FROM dm_emoji_reactions WHERE dm_id = $1 AND user_id = $2 AND emoji = $3 RETURNING *',
      [dmId, req.user.id, emoji]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Reaction not found' });
    // Mirror of the add route above: the removal reaches both sides live.
    const io = req.app.get('io');
    if (io) {
      let counterpartHears = false;
      try {
        counterpartHears = !(await counterpartyIsBanned(req.user.id, counterpart));
      } catch (audienceErr) {
        console.error('DM reaction removal audience check failed:', audienceErr.message);
      }
      const payload = { dmId, emoji, userId: req.user.id, userName: req.user.name };
      if (counterpartHears) io.to(`user:${counterpart}`).emit('dm_reaction_removed', payload);
      io.to(`user:${req.user.id}`).emit('dm_reaction_removed', payload);
    }
    res.json({ message: 'Reaction removed' });
  } catch (err) {
    console.error('DM remove react error:', err);
    res.status(500).json({ error: 'Failed to remove reaction' });
  }
});

// GET /api/dm/:userId/venue-votes - Get venue votes for a DM conversation
router.get('/dm/:userId/venue-votes', [param('userId').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid user ID')], async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;
    const otherUserId = parseInt(req.params.userId);
    // Mutual invisibility covers shared DM metadata reads, not just messages.
    if (await isBlockedBetween(req.user.id, otherUserId)) {
      return res.status(403).json({ error: 'You can no longer interact with this user.' });
    }
    if (await counterpartyIsBanned(req.user.id, otherUserId)) {
      return res.status(403).json({ error: 'You can no longer interact with this user.' });
    }
    const { user1, user2 } = dmPairKey(req.user.id, otherUserId);
    const result = await pool.query(DM_VOTE_TALLY_SQL, [user1, user2]);
    // The reader's own view of each option's deal (sockets/handlers.js
    // dmVotesFor): a drink deal only when we know the reader is 21, whatever
    // the other person may see. A failed deals read answers the tally without
    // its deals.
    const votesOf = await dmVotesFor(result.rows, [req.user.id]);
    res.json({ votes: votesOf(req.user.id) });
  } catch (err) {
    console.error('DM venue votes error:', err);
    res.status(500).json({ error: 'Failed to get votes' });
  }
});

// POST /api/dm/:userId/venue-votes - Vote for a venue in a DM conversation
router.post('/dm/:userId/venue-votes',
  [
    param('userId').isInt({ min: 1, max: INT4_MAX }),
    // (venue_id below is safe already: isString() is itself a shape check, and the
    // handler re-tests `typeof === 'string'` before slicing.)
    scalarOnly(body('venue_name'), 'venue name').trim().isLength({ min: 1, max: 255 }),
    body('venue_id').optional({ values: 'null' }).isString(),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const otherUserId = parseInt(req.params.userId);
      const { user1, user2 } = dmPairKey(req.user.id, otherUserId);
      if (await isBlockedBetween(req.user.id, otherUserId)) {
        return res.status(403).json({ error: 'You can no longer interact with this user.' });
      }
      if (!(await hasDmRelationship(req.user.id, otherUserId))) {
        return res.status(403).json({ error: NOT_CONNECTED_MESSAGE });
      }
      const venue_name = stripHtml(req.body.venue_name);
      // Clamped, exactly as the socket twin does.
      const venue_id = typeof req.body.venue_id === 'string' ? req.body.venue_id.slice(0, 255) : null;
      // Google's text is screened as Google's text, as dm_vote_venue screens it; see
      // moderateVenueText.
      if (rejectIfProfaneVenue(res, venue_name, venue_id)) return;
      // This was read, DELETE, INSERT as three separate autocommit statements —
      // the exact race sockets/handlers.js fixed in dm_vote_venue. Two taps in
      // flight both saw "no existing vote", both deleted, and both inserted:
      // the UNIQUE key is (pair, user, venue_name), so two DIFFERENT venue names
      // both survive and one person holds two live votes in a two-person
      // conversation, while two taps on the SAME venue race the unique
      // constraint into a swallowed 500.
      const voteClient = await pool.connect();
      try {
        await voteClient.query('BEGIN');
        await voteClient.query(
          "SELECT pg_advisory_xact_lock(hashtext('dmvote:' || $1::text || ':' || $2::text || ':' || $3::text))",
          [String(user1), String(user2), String(req.user.id)]
        );
        const existing = await voteClient.query(
          `SELECT id FROM dm_venue_votes WHERE user1_id = $1 AND user2_id = $2 AND user_id = $3 AND venue_name = $4`,
          [user1, user2, req.user.id, venue_name]
        );
        await voteClient.query(
          `DELETE FROM dm_venue_votes WHERE user1_id = $1 AND user2_id = $2 AND user_id = $3`,
          [user1, user2, req.user.id]
        );
        if (existing.rows.length === 0) {
          await voteClient.query(
            `INSERT INTO dm_venue_votes (user1_id, user2_id, user_id, venue_name, venue_id) VALUES ($1, $2, $3, $4, $5)`,
            [user1, user2, req.user.id, venue_name, venue_id]
          );
        }
        await voteClient.query('COMMIT');
      } catch (txErr) {
        await voteClient.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        voteClient.release();
      }
      // Return updated tallies, as the voter's own view of each option's deal
      // (dmVotesFor, the read dm_vote_venue makes).
      const result = await pool.query(DM_VOTE_TALLY_SQL, [user1, user2]);
      const votesOf = await dmVotesFor(result.rows, [req.user.id]);
      res.json({ votes: votesOf(req.user.id) });
    } catch (err) {
      console.error('DM venue vote error:', err);
      res.status(500).json({ error: 'Failed to vote' });
    }
  }
);

// PUT /api/dm/:messageId/read - Mark a DM as read
router.put('/dm/:messageId/read', param('messageId').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid message ID'), async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;
    const messageId = parseInt(req.params.messageId);

    // EVERYTHING FROM THAT PERSON UP TO THIS ID, not this one row. The app
    // marks once per 1.5 s per open thread (the badge push fans out to every
    // device) and sends the newest id it saw, so in a burst ("omg", then "look
    // at this") only the last one was marked. The first stayed unread, went
    // on the app icon while the thread was on screen and came back on the
    // list's row after the next reload. Bounded by the named row's own sender
    // and by its id, so a mark in one thread never reads another thread and
    // never a message that had not arrived yet. The older rows are swept the
    // way GET /dm/:userId sweeps on open, hidden ones included: nothing of
    // theirs comes back (the answer is the named row's ack), and an unhide
    // then restores a message already read instead of a badge. The named row
    // itself keeps the takedown predicate, and the 404 below is still decided
    // by it alone.
    const result = await pool.query(
      `UPDATE direct_messages SET read_status = TRUE
       WHERE receiver_id = $2
         AND (
           (id = $1 AND COALESCE(is_hidden, false) = false AND sender_deleted_at IS NULL)
           OR (id < $1 AND read_status = FALSE AND sender_id = (
             SELECT t.sender_id FROM direct_messages t
              WHERE t.id = $1 AND t.receiver_id = $2
                AND COALESCE(t.is_hidden, false) = false AND t.sender_deleted_at IS NULL
           ))
         )
       RETURNING id, read_status`,
      [messageId, req.user.id]
    );

    const named = result.rows.find((r) => Number(r.id) === messageId);
    if (!named) {
      // Same answer for "no such message", "not yours" and "taken down" — the
      // status code must not tell a holder of the id which one it was.
      return res.status(404).json({ error: 'Message not found' });
    }

    res.json({ message: named });
    pushBadgeSync(req.user.id).catch(() => {});
  } catch (err) {
    console.error('Mark read error:', err);
    res.status(500).json({ error: 'Failed to mark message as read' });
  }
});

// GET /api/dm/:userId/pinned-venue - Get pinned venue for a DM conversation
router.get('/dm/:userId/pinned-venue', [param('userId').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid user ID')], async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;
    const otherUserId = parseInt(req.params.userId);
    // Mutual invisibility covers shared DM metadata reads, not just messages.
    if (await isBlockedBetween(req.user.id, otherUserId)) {
      return res.status(403).json({ error: 'You can no longer interact with this user.' });
    }
    // the pin and unpin writes refuse one through hasDmRelationship, and this
    // read could still serve a pin the banned account set, under their name.
    if (await counterpartyIsBanned(req.user.id, otherUserId)) {
      return res.status(403).json({ error: 'You can no longer interact with this user.' });
    }
    const { user1, user2 } = dmPairKey(req.user.id, otherUserId);
    const result = await pool.query(
      `SELECT venue_name, venue_address, venue_id, venue_rating, venue_photo_url, pinned_by, u.name AS pinned_by_name
       FROM dm_pinned_venues pv LEFT JOIN users u ON u.id = pv.pinned_by
       WHERE pv.user1_id = $1 AND pv.user2_id = $2`,
      [user1, user2]
    );
    res.json({ venue: result.rows[0] || null });
  } catch (err) {
    console.error('DM pinned venue error:', err);
    res.status(500).json({ error: 'Failed to get pinned venue' });
  }
});

// PUT /api/dm/:userId/pinned-venue - Pin or update a venue for a DM conversation
router.put('/dm/:userId/pinned-venue',
  [
    param('userId').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid user ID'),
    body('venue_name').isString().withMessage('Venue name is required')
      .trim().isLength({ min: 1, max: 255 }).withMessage('Venue name is required'),
  ],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;
      const otherUserId = parseInt(req.params.userId);
      if (await isBlockedBetween(req.user.id, otherUserId)) {
        return res.status(403).json({ error: 'You can no longer interact with this user.' });
      }
      // Same gate as the venue-vote route. dm_pinned_venues is an UPSERT on the
      // ordered pair, so an outsider writing here overwrites what those two
      // people pinned — the exact case sockets/handlers.js closed on its side.
      if (!(await hasDmRelationship(req.user.id, otherUserId))) {
        return res.status(403).json({ error: NOT_CONNECTED_MESSAGE });
      }
      const { user1, user2 } = dmPairKey(req.user.id, otherUserId);
      const venue_name = stripHtml(req.body.venue_name).slice(0, 255);
      const venue_address = req.body.venue_address ? stripHtml(String(req.body.venue_address)).slice(0, 512) : null;
      const venue_id = typeof req.body.venue_id === 'string' ? req.body.venue_id.slice(0, 256) : null;
      // Google's text is screened as Google's text, as dm_pin_venue screens it; see
      // moderateVenueText.
      if (rejectIfProfaneVenue(res, venue_name, venue_id)) return;
      if (venue_address && rejectIfProfaneVenue(res, venue_address, venue_id)) return;
      // NUMERIC(2,1) and a five-star scale; see the socket twin.
      const venue_rating = Number.isFinite(req.body.venue_rating) && req.body.venue_rating >= 0 && req.body.venue_rating <= 5
        ? req.body.venue_rating : null;
      const venue_photo_url = safeVenuePhotoUrl(req.body.venue_photo_url);

      await pool.query(
        `INSERT INTO dm_pinned_venues (user1_id, user2_id, venue_name, venue_address, venue_id, venue_rating, venue_photo_url, pinned_by, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
         ON CONFLICT (user1_id, user2_id) DO UPDATE SET
           venue_name = EXCLUDED.venue_name, venue_address = EXCLUDED.venue_address, venue_id = EXCLUDED.venue_id,
           venue_rating = EXCLUDED.venue_rating, venue_photo_url = EXCLUDED.venue_photo_url,
           pinned_by = EXCLUDED.pinned_by, updated_at = NOW()`,
        [user1, user2, venue_name, venue_address, venue_id, venue_rating, venue_photo_url, req.user.id]
      );

      const venue = { venue_name, venue_address, venue_id, venue_rating, venue_photo_url, pinned_by: req.user.id };
      /* THE ANNOUNCEMENT IS IN THE SHAPE THE CLIENT ACTUALLY READS, which it
         was not. This emitted `{ userId, venue }` while sockets/handlers.js
         emits the fields FLAT alongside `withUserId`, and App.js's listener
         gates on `data.withUserId` and then reads `data.venue_name`. Against
         the nested payload that gate saw undefined, returned early, and the
         update was dropped. So the comment below was half right: this route
         told nobody, and adding an emit in a shape nothing parses did not
         change that.
      */
      const io = req.app.get('io');
      if (io) {
        io.to(`user:${otherUserId}`).emit('dm_venue_pinned', { ...venue, withUserId: req.user.id });
        io.to(`user:${req.user.id}`).emit('dm_venue_pinned', { ...venue, withUserId: otherUserId });
      }
      res.json({ venue });
    } catch (err) {
      console.error('DM pin venue error:', err);
      res.status(500).json({ error: 'Failed to pin venue' });
    }
  }
);

/* DELETE /api/dm/:userId/pinned-venue - take the pin down.
 *
 * WHY THIS DID NOT EXIST. dm_pinned_venues UPSERTS on the ordered pair, so a
 * pin could be REPLACED forever and never cleared: once a DM had a pinned
 * venue, that 36pt strip was in the conversation for good. DmDetail's own note
 * recorded the consequence honestly rather than papering over it: PinStrip
 * draws an Unpin item only when handed a callback, "there is no unpin anywhere
 * in this product", and "a menu item that cannot unpin is the dead control
 * house rule 5 bans, so it is not drawn". The screen was right; the door
 * was one-way.
 */
router.delete('/dm/:userId/pinned-venue',
  [param('userId').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid user ID')],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;
      const otherUserId = parseInt(req.params.userId);
      if (await isBlockedBetween(req.user.id, otherUserId)) {
        return res.status(403).json({ error: 'You can no longer interact with this user.' });
      }
      if (!(await hasDmRelationship(req.user.id, otherUserId))) {
        return res.status(403).json({ error: NOT_CONNECTED_MESSAGE });
      }
      const { user1, user2 } = dmPairKey(req.user.id, otherUserId);

      await pool.query(
        'DELETE FROM dm_pinned_venues WHERE user1_id = $1 AND user2_id = $2',
        [user1, user2]
      );

      /*
         The same event the PIN uses, with venue_name null.

         A null name is the honest value for "there is no pinned venue" and is
         exactly what the history read returns for a pair that never pinned
         one, so the listener needs one branch rather than a new code path.
      */
      const io = req.app.get('io');
      if (io) {
        io.to(`user:${otherUserId}`).emit('dm_venue_pinned', { venue_name: null, withUserId: req.user.id });
        io.to(`user:${req.user.id}`).emit('dm_venue_pinned', { venue_name: null, withUserId: otherUserId });
      }
      res.json({ venue: null });
    } catch (err) {
      console.error('DM unpin venue error:', err);
      res.status(500).json({ error: 'Failed to unpin venue' });
    }
  }
);

module.exports = router;
// routes/admin.js, when a moderator's takedown retires a pinned message.
module.exports.broadcastPins = broadcastPins;
