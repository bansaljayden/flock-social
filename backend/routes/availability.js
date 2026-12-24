const express = require('express');
const { body } = require('express-validator');
const pool = require('../config/database');
const { authenticate } = require('../middleware/auth');
const { rejectIfProfane } = require('../utils/moderation');
// Shape before content — see validators/shape.js.
const { scalarOnly, freeText, rejectInvalid } = require('../validators/shape');
const { pushIfOffline, isPushConfigured } = require('../services/pushHelper');
const { ownAvatar } = require('../utils/ownAvatar');

const router = express.Router();
router.use(authenticate);

// In memory: a miss costs one extra notification.
const SENDER_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const RECIPIENT_COOLDOWN_MS = 60 * 60 * 1000;
const PULSE_PUSH_MAX = 20000;
const lastPulsePushBySender = new Map(); // senderId -> ms
const lastPulsePushByRecipient = new Map(); // recipientId -> ms

// Never cleared, which would give everybody a fresh window at once.
function sweepPulsePushes(now) {
  for (const [k, ts] of lastPulsePushBySender) {
    if (now - ts > SENDER_COOLDOWN_MS) lastPulsePushBySender.delete(k);
  }
  for (const [k, ts] of lastPulsePushByRecipient) {
    if (now - ts > RECIPIENT_COOLDOWN_MS) lastPulsePushByRecipient.delete(k);
  }
  // Then the oldest, which are closest to expiring.
  while (lastPulsePushBySender.size > PULSE_PUSH_MAX) {
    lastPulsePushBySender.delete(lastPulsePushBySender.keys().next().value);
  }
  while (lastPulsePushByRecipient.size > PULSE_PUSH_MAX) {
    lastPulsePushByRecipient.delete(lastPulsePushByRecipient.keys().next().value);
  }
}

// Default expiry: end of "tonight" — 4am next-day in user's local TZ.
function clampExpiry(clientExpiry) {
  const now = Date.now();
  const cap = now + 36 * 60 * 60 * 1000;
  if (!clientExpiry) return new Date(now + 12 * 60 * 60 * 1000); // default 12h
  const t = new Date(clientExpiry).getTime();
  if (isNaN(t)) return new Date(now + 12 * 60 * 60 * 1000);
  if (t <= now) return new Date(now + 60 * 60 * 1000); // min 1h forward
  if (t > cap) return new Date(cap);
  return new Date(t);
}

router.post('/',
  // isIn() accepts ["down"], which stays an array.
  scalarOnly(body('status'), 'status').isIn(['down', 'maybe', 'not']).withMessage('status must be down, maybe, or not'),
  freeText(body('note').optional({ nullable: true }), 'note').isLength({ max: 80 }).withMessage('Keep the note under 80 characters'),
  scalarOnly(body('expires_at').optional({ nullable: true }), 'expiry').isISO8601().withMessage('Invalid expiry time'),
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

      const { status, note, expires_at } = req.body;

      // Same screen every other broadcast text field gets (Apple 1.2).
      if (note && rejectIfProfane(res, note)) return;

      const expiry = clampExpiry(expires_at);

      // Rule 2 above: the push is for a pulse that BECOMES 'down'.
      let wasAlreadyDown = false;
      const couldPush = status === 'down' && isPushConfigured();
      if (couldPush) {
        const prior = await pool.query(
          'SELECT status FROM availability_pulses WHERE user_id = $1 AND expires_at > NOW()',
          [req.user.id]
        );
        wasAlreadyDown = prior.rows[0]?.status === 'down';
      }

      const result = await pool.query(
        `INSERT INTO availability_pulses (user_id, status, note, set_at, expires_at)
         VALUES ($1, $2, $3, NOW(), $4)
         ON CONFLICT (user_id) DO UPDATE
           SET status = EXCLUDED.status,
               note = EXCLUDED.note,
               set_at = NOW(),
               expires_at = EXCLUDED.expires_at
         RETURNING status, note, set_at, expires_at`,
        [req.user.id, status, note || null, expiry]
      );

      const pulse = result.rows[0];

      // Broadcast to all friends so their UI updates live
      const io = req.app.get('io');
      let friendIds = [];
      if (io) {
        const avatar = await ownAvatar(req.user.id);
        // Read last, so a friend removed a moment ago is not sent it. Blocks are filtered here too:
        // a block deletes the friendship in a separate statement.
        const friends = await pool.query(
          `SELECT CASE WHEN f.requester_id = $1 THEN f.addressee_id ELSE f.requester_id END AS friend_id
           FROM friendships f
           JOIN users u
             ON u.id = CASE WHEN f.requester_id = $1 THEN f.addressee_id ELSE f.requester_id END
           WHERE f.status = 'accepted' AND (f.requester_id = $1 OR f.addressee_id = $1)
             AND COALESCE(u.is_banned, FALSE) = FALSE
             AND NOT EXISTS (
               SELECT 1 FROM user_blocks b
               WHERE (b.blocker_id = $1 AND b.blocked_id = u.id)
                  OR (b.blocker_id = u.id AND b.blocked_id = $1)
             )`,
          [req.user.id]
        );
        friendIds = friends.rows.map((r) => r.friend_id);
        const payload = {
          userId: req.user.id,
          name: req.user.name,
          profile_image_url: avatar,
          status: pulse.status,
          note: pulse.note,
          setAt: pulse.set_at,
          expiresAt: pulse.expires_at,
        };
        for (const r of friends.rows) {
          io.to(`user:${r.friend_id}`).emit('availability_updated', payload);
        }
      }

      res.json({ pulse });

      // After the response.
      if (couldPush && !wasAlreadyDown && friendIds.length > 0) {
        try {
          const now = Date.now();
          sweepPulsePushes(now);
          const senderLast = lastPulsePushBySender.get(req.user.id);
          if (senderLast == null || now - senderLast >= SENDER_COOLDOWN_MS) {
            // Claimed before the sends, so two pulses landing together cannot both pass.
            lastPulsePushBySender.set(req.user.id, now);
            // The note is the whole message.
            const bodyText = pulse.note ? `"${pulse.note}"` : 'Tap to make a plan.';
            await Promise.allSettled(
              friendIds
                .filter((id) => {
                  const last = lastPulsePushByRecipient.get(id);
                  if (last != null && now - last < RECIPIENT_COOLDOWN_MS) return false;
                  lastPulsePushByRecipient.set(id, now);
                  return true;
                })
                .map(async (id) => {
                  const result = await pushIfOffline(io, id,
                    `${req.user.name} is free tonight`,
                    bodyText,
                    { type: 'availability_pulse', fromUserId: String(req.user.id) }
                  );
                  // Somebody online was sent nothing, so their hour goes back.
                  const nothingSent = !result || result.skipped || result.sent === 0;
                  if (nothingSent && lastPulsePushByRecipient.get(id) === now) lastPulsePushByRecipient.delete(id);
                  return result;
                })
            );
          }
        } catch (pushErr) {
          console.error('Availability push error:', pushErr.message);
        }
      }
    } catch (err) {
      console.error('Set availability error:', err);
      // The push runs after the response, so a failure must not answer twice.
      if (!res.headersSent) res.status(500).json({ error: 'Failed to set availability' });
    }
  }
);

router.delete('/', async (req, res) => {
  try {
    await pool.query('DELETE FROM availability_pulses WHERE user_id = $1', [req.user.id]);

    const io = req.app.get('io');
    if (io) {
      // Filtered like the other two.
      const friends = await pool.query(
        `SELECT CASE WHEN f.requester_id = $1 THEN f.addressee_id ELSE f.requester_id END AS friend_id
         FROM friendships f
         JOIN users u
           ON u.id = CASE WHEN f.requester_id = $1 THEN f.addressee_id ELSE f.requester_id END
         WHERE f.status = 'accepted' AND (f.requester_id = $1 OR f.addressee_id = $1)
           AND COALESCE(u.is_banned, FALSE) = FALSE
           AND NOT EXISTS (
             SELECT 1 FROM user_blocks b
             WHERE (b.blocker_id = $1 AND b.blocked_id = u.id)
                OR (b.blocker_id = u.id AND b.blocked_id = $1)
           )`,
        [req.user.id]
      );
      for (const r of friends.rows) {
        io.to(`user:${r.friend_id}`).emit('availability_updated', { userId: req.user.id, status: null });
      }
    }

    res.json({ message: 'Cleared' });
  } catch (err) {
    console.error('Clear availability error:', err);
    res.status(500).json({ error: 'Failed to clear availability' });
  }
});

router.get('/me', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT status, note, set_at, expires_at
       FROM availability_pulses
       WHERE user_id = $1 AND expires_at > NOW()`,
      [req.user.id]
    );
    res.json({ pulse: result.rows[0] || null });
  } catch (err) {
    console.error('Get my availability error:', err);
    res.status(500).json({ error: 'Failed to get availability' });
  }
});

router.get('/friends', async (req, res) => {
  try {
    // As above: a name, a photo and a note somebody typed.
    const result = await pool.query(
      `SELECT u.id, u.name, CASE WHEN LENGTH(u.profile_image_url) > 12000 THEN NULL ELSE u.profile_image_url END AS profile_image_url,
              ap.status, ap.note, ap.set_at, ap.expires_at
       FROM friendships f
       JOIN users u ON u.id = CASE WHEN f.requester_id = $1 THEN f.addressee_id ELSE f.requester_id END
       JOIN availability_pulses ap ON ap.user_id = u.id
       WHERE f.status = 'accepted'
         AND (f.requester_id = $1 OR f.addressee_id = $1)
         AND ap.expires_at > NOW()
         AND COALESCE(u.is_banned, FALSE) = FALSE
         AND NOT EXISTS (
           SELECT 1 FROM user_blocks b
           WHERE (b.blocker_id = $1 AND b.blocked_id = u.id)
              OR (b.blocker_id = u.id AND b.blocked_id = $1)
         )
       ORDER BY
         CASE ap.status WHEN 'down' THEN 1 WHEN 'maybe' THEN 2 ELSE 3 END,
         ap.set_at DESC`,
      [req.user.id]
    );
    res.json({ friends: result.rows });
  } catch (err) {
    console.error('Get friends availability error:', err);
    res.status(500).json({ error: 'Failed to get friend availability' });
  }
});

module.exports = router;

// Tests reset both cooldowns.
module.exports.__resetPulseWindows = () => {
  lastPulsePushBySender.clear();
  lastPulsePushByRecipient.clear();
};
