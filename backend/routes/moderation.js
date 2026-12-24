const express = require('express');
const { body, param } = require('express-validator');
const pool = require('../config/database');
const { authenticate } = require('../middleware/auth');
const { invalidateBlockCache } = require('../utils/blocks');
const { scalarOnly, freeText, rejectInvalid } = require('../validators/shape');
// The story feed's visibility rule, defined once.
const { storyVisibilitySql } = require('../utils/relationships');
const { createUserBudget } = require('../utils/probeBudget');
const { listedNightNamed } = require('../services/listedNights');

const router = express.Router();
router.use(authenticate);

const INT4_MAX = 2147483647;

// The table has a CHECK with the same list, so a new type needs a migration (safetyFlow.test.js).
const VALID_CONTENT_TYPES = ['flock_message', 'dm', 'profile', 'story', 'venue_review', 'venue_promotion', 'guest_rsvp', 'venue_event', 'venue_reply'];
const VALID_REASONS = ['spam', 'harassment', 'hate', 'sexual', 'violence', 'self_harm', 'other'];

// A reporter must not be able to infer the state of the queue from the wording.
const REPORT_ACCEPTED = 'Report received. Our team will review it promptly.';

const reportHourly = new Map(); // userId -> { count, resetAt }
const REPORTS_PER_HOUR = 10;

function allowReport(userId) {
  const now = Date.now();
  if (reportHourly.size > 5000) {
    for (const [k, v] of reportHourly) { if (now > v.resetAt) reportHourly.delete(k); }
  }
  let entry = reportHourly.get(userId);
  if (!entry || now > entry.resetAt) {
    entry = { count: 0, resetAt: now + 60 * 60 * 1000 };
    reportHourly.set(userId, entry);
  }
  if (entry.count >= REPORTS_PER_HOUR) return false;
  entry.count += 1;
  return true;
}

// Nobody posted it, so the report names the night itself (services/listedNights.js).
function nameListedNight(req, res, next) {
  const night = req.body && req.body.content_type === 'venue_event' ? listedNightNamed(req.body.content_id) : null;
  if (night) {
    req.listedNight = night;
    delete req.body.content_id;
  }
  next();
}

router.post('/reports',
  nameListedNight,
  [
    scalarOnly(body('content_type'), 'content type').isIn(VALID_CONTENT_TYPES).withMessage('Invalid content type'),
    scalarOnly(body('reason'), 'reason').isIn(VALID_REASONS).withMessage('Invalid reason'),
    // toInt(), so the check below against req.user.id compares two numbers.
    scalarOnly(body('content_id').optional({ values: 'null' }), 'content id').isInt({ min: 1, max: 2147483647 }).withMessage('Invalid content id').toInt(),
    scalarOnly(body('reported_user_id').optional({ values: 'null' }), 'user id').isInt({ min: 1, max: 2147483647 }).withMessage('Invalid user id').toInt(),
    // A moderator reads this, and an array would keep its markup.
    freeText(body('details').optional(), 'details').isLength({ max: 1000 }),
  ],
  async (req, res) => {
    try {
      // Before the meter, so only real reports spend it.
      if (rejectInvalid(req, res)) return;

      const { content_type, content_id, reported_user_id, reason, details } = req.body;

      // Neither would leave nothing to hide and nobody to ban.
      const listedNight = req.listedNight || null;
      if (!content_id && !reported_user_id && !listedNight) {
        return res.status(400).json({ error: 'A report has to name the message or the person it is about.' });
      }

      if (reported_user_id && reported_user_id === req.user.id) {
        return res.status(400).json({ error: 'You cannot report yourself' });
      }

      if (!allowReport(req.user.id)) {
        return res.status(429).json({ error: 'You have filed a lot of reports recently. Try again in a little while.' });
      }

      // For the INSERT, when the client could not name them.
      let contentAuthorId = null;
      if (content_id) {
        let row = null;
        if (content_type === 'flock_message') {
          const r = await pool.query(
            `SELECT m.sender_id, COALESCE(m.is_hidden, false) AS is_hidden FROM messages m
             JOIN flock_members fm ON fm.flock_id = m.flock_id AND fm.user_id = $2 AND fm.status = 'accepted'
             WHERE m.id = $1`,
            [content_id, req.user.id]
          );
          row = r.rows[0] || null;
        } else if (content_type === 'dm') {
          const r = await pool.query(
            `SELECT sender_id, COALESCE(is_hidden, false) AS is_hidden FROM direct_messages
             WHERE id = $1 AND (sender_id = $2 OR receiver_id = $2)`,
            [content_id, req.user.id]
          );
          row = r.rows[0] || null;
        } else if (content_type === 'venue_review') {
          // Public surface: anyone who can see the review can report it.
          const r = await pool.query(
            `SELECT user_id AS sender_id, COALESCE(is_hidden, false) AS is_hidden FROM venue_reviews
             WHERE id = $1`,
            [content_id]
          );
          row = r.rows[0] || null;
        } else if (content_type === 'venue_reply') {
          const r = await pool.query(
            `SELECT venue_reply_user_id AS sender_id,
                    (COALESCE(is_hidden, false) OR venue_reply_hidden) AS is_hidden
               FROM venue_reviews
              WHERE id = $1 AND venue_reply IS NOT NULL AND venue_replied_at IS NOT NULL`,
            [content_id]
          );
          row = r.rows[0] || null;
        } else if (content_type === 'venue_promotion') {
          const r = await pool.query(
            `SELECT venue_user_id AS sender_id, COALESCE(is_hidden, false) AS is_hidden FROM venue_promotions
             WHERE id = $1`,
            [content_id]
          );
          row = r.rows[0] || null;
        } else if (content_type === 'venue_event') {
          const r = await pool.query(
            `SELECT venue_user_id AS sender_id, COALESCE(is_hidden, false) AS is_hidden FROM venue_events
             WHERE id = $1`,
            [content_id]
          );
          row = r.rows[0] || null;
        } else if (content_type === 'guest_rsvp') {
          // Only accepted members can see a guest's answer, so only they can report it. sender_id
          // is NULL: there is no account behind a guest.
          const r = await pool.query(
            `SELECT NULL::int AS sender_id, COALESCE(gr.is_hidden, false) AS is_hidden FROM guest_rsvps gr
             JOIN flock_members fm ON fm.flock_id = gr.flock_id AND fm.user_id = $2 AND fm.status = 'accepted'
             WHERE gr.id = $1`,
            [content_id, req.user.id]
          );
          row = r.rows[0] || null;
        } else if (content_type === 'story') {
          // As the feed, or anybody could probe stories they cannot see.
          const r = await pool.query(
            `SELECT s.user_id AS sender_id, COALESCE(s.is_hidden, false) AS is_hidden FROM stories s
             WHERE s.id = $1
               AND ${storyVisibilitySql({
                 viewer: '$2',
                 includeOwn: true,
                 excludeHidden: false,
                 excludeBannedAuthor: false,
               })}`,
            [content_id, req.user.id]
          );
          row = r.rows[0] || null;
        }
        if (!row) {
          return res.status(400).json({ error: 'That content could not be found' });
        }
        // `!= null`: a guest has no author, and "no author" must not read as "the author is me".
        if (row.sender_id != null && row.sender_id === req.user.id) {
          return res.status(400).json({ error: 'You cannot report your own content' });
        }
        if (row.is_hidden) {
          return res.status(201).json({ message: REPORT_ACCEPTED, report: null });
        }
        contentAuthorId = row.sender_id != null ? row.sender_id : null;
        if (reported_user_id && row.sender_id !== reported_user_id) {
          return res.status(400).json({ error: 'Reported user does not match the content author' });
        }
      } else if (reported_user_id) {
        // The block route already 404s an unknown id; so does this.
        const target = await pool.query('SELECT id FROM users WHERE id = $1', [reported_user_id]);
        if (target.rows.length === 0) {
          return res.status(404).json({ error: 'User not found' });
        }
      }

      // The same success, without a second row or alert.
      const reportedId = reported_user_id || contentAuthorId || null;

      // Copied now because the block that usually follows a report deletes the request.
      let evidence = '';
      if (!content_id && reportedId) {
        try {
          const sent = await pool.query(
            'SELECT first_message FROM friendships WHERE requester_id = $1 AND addressee_id = $2 AND first_message IS NOT NULL AND first_message_hidden IS NOT TRUE',
            [reportedId, req.user.id]
          );
          if (sent.rows.length > 0 && sent.rows[0].first_message) {
            evidence = `Message on their friend request: ${sent.rows[0].first_message}`;
          }
        } catch (lookupErr) {
          console.error('Report: the friend request message was not read:', lookupErr.message);
        }
      }
      const client = await pool.connect();
      let result;
      try {
        await client.query('BEGIN');
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtext('content_report:' || $1::text || ':' || $2::text || ':' || $3::text || ':' || $4::text))",
          [String(req.user.id), content_type, String(content_id || ''), String(reportedId || '')]
        );
        const dupe = await client.query(
          `SELECT id, status, created_at FROM content_reports
           WHERE reporter_id = $1
             AND content_type = $2
             AND content_id IS NOT DISTINCT FROM $3::int
             AND reported_user_id IS NOT DISTINCT FROM $4::int
             AND status IN ('open', 'under_review')
             AND ($5::text IS NULL OR starts_with(details, $5::text))
           LIMIT 1`,
          [req.user.id, content_type, content_id || null, reportedId, listedNight]
        );
        if (dupe.rows.length > 0) {
          // The block that follows deletes the request, and this is the only copy.
          if (evidence) {
            await client.query(
              `UPDATE content_reports SET details = CONCAT_WS(E'\\n\\n', NULLIF(details, ''), $2::text)
                WHERE id = $1 AND POSITION($2::text IN COALESCE(details, '')) = 0`,
              [dupe.rows[0].id, evidence]
            );
          }
          await client.query('COMMIT');
          return res.status(201).json({ message: REPORT_ACCEPTED, report: dupe.rows[0] });
        }

        result = await client.query(
          `INSERT INTO content_reports (reporter_id, reported_user_id, content_type, content_id, reason, details)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id, status, created_at`,
          [req.user.id, reportedId, content_type, content_id || null, reason, [listedNight, details, evidence].filter(Boolean).join('\n\n') || null]
        );
        await client.query('COMMIT');
      } catch (txErr) {
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }

      // Alert moderators (A6 — push/email). Fire-and-forget; never block the reporter.
      try {
        const { alertModerators } = require('../services/moderationAlerts');
        alertModerators(req.app.get('io'), {
          reportId: result.rows[0].id, content_type, reason, reporter: req.user.name,
        }).catch(() => {});
      } catch (_) { /* alerts service optional until A6 lands */ }

      res.status(201).json({ message: REPORT_ACCEPTED, report: result.rows[0] });
    } catch (err) {
      if (err.code === '23514') {
        console.error(
          `[MODERATION] REPORT REJECTED BY THE DATABASE — content_type "${req.body?.content_type}" is not in the content_reports CHECK constraint. ` +
          'A reportable surface is unreachable; add a migration widening content_reports_content_type_check.',
          err.constraint || ''
        );
      } else {
        console.error('Create report error:', err);
      }
      res.status(500).json({ error: 'Failed to submit report' });
    }
  }
);

const BLOCK_LIST_LIMIT = 500;

router.get('/blocks', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT b.blocked_id AS user_id, u.name, CASE WHEN LENGTH(u.profile_image_url) > 12000 THEN NULL ELSE u.profile_image_url END AS profile_image_url, b.created_at
       FROM user_blocks b JOIN users u ON u.id = b.blocked_id
       WHERE b.blocker_id = $1
       ORDER BY b.created_at DESC
       LIMIT $2`,
      [req.user.id, BLOCK_LIST_LIMIT + 1]
    );
    const truncated = result.rows.length > BLOCK_LIST_LIMIT;
    res.json({ blocked: result.rows.slice(0, BLOCK_LIST_LIMIT), truncated });
  } catch (err) {
    console.error('List blocks error:', err);
    res.status(500).json({ error: 'Failed to list blocked users' });
  }
});

// Says whether an id has an account, so it has a probe budget. A banned account answers 404 like a
// missing one.
const BLOCK_PROBE_HOURLY = 60;
const BLOCK_PROBE_DAILY = 150;
const blockProbeBudget = createUserBudget({ name: 'block-probe', hourly: BLOCK_PROBE_HOURLY, daily: BLOCK_PROBE_DAILY });

router.post('/blocks/:userId', [param('userId').isInt({ min: 1, max: INT4_MAX })], async (req, res) => {
  try {
    if (rejectInvalid(req, res, 'Invalid user id')) return;
    const blockedId = parseInt(req.params.userId, 10);
    if (blockedId === req.user.id) return res.status(400).json({ error: 'You cannot block yourself' });

    // The single response for "nothing here".
    const miss = () => res.status(404).json({ error: 'User not found' });

    // First: the caller's own rows, which decide whether this is a probe at all.
    const already = await pool.query(
      'SELECT 1 FROM user_blocks WHERE blocker_id = $1 AND blocked_id = $2',
      [req.user.id, blockedId]
    );

    // Charged on every probe at a stranger, hit or miss.
    const withinBudget = already.rows.length > 0 || blockProbeBudget.allow(req.user.id);

    const exists = await pool.query(
      'SELECT id FROM users WHERE id = $1 AND is_banned IS NOT TRUE',
      [blockedId]
    );
    if (!withinBudget || exists.rows.length === 0) return miss();

    // One statement, so the block and the clean-up land together. On pool.query, because the
    // DROP/TRUNCATE guard wraps only that.
    await pool.query(
      `WITH placed AS (
         INSERT INTO user_blocks (blocker_id, blocked_id) VALUES ($1, $2)
         ON CONFLICT (blocker_id, blocked_id) DO NOTHING
         RETURNING 1
       ), hushed AS (
         UPDATE friendships SET status = 'withdrawn', first_message = NULL, first_message_client_id = NULL, first_message_at = NULL
          WHERE ((requester_id = $1 AND addressee_id = $2)
             OR (requester_id = $2 AND addressee_id = $1))
            AND status = 'declined'
       )
       DELETE FROM friendships
        WHERE ((requester_id = $1 AND addressee_id = $2)
           OR (requester_id = $2 AND addressee_id = $1))
          AND status NOT IN ('declined', 'withdrawn')`,
      [req.user.id, blockedId]
    );

    // Live location and typing read the cached answer.
    invalidateBlockCache(req.user.id, blockedId);

    const io = req.app.get('io');
    if (io) {
      io.to(`user:${blockedId}`).emit('blocked_by', { userId: req.user.id });
      io.to(`user:${req.user.id}`).emit('blocked_by', { userId: blockedId });
    }

    res.status(201).json({ message: 'User blocked' });
  } catch (err) {
    console.error('Block user error:', err);
    res.status(500).json({ error: 'Failed to block user' });
  }
});

router.delete('/blocks/:userId', [param('userId').isInt({ min: 1, max: INT4_MAX })], async (req, res) => {
  try {
    if (rejectInvalid(req, res, 'Invalid user id')) return;
    const blockedId = parseInt(req.params.userId, 10);
    const result = await pool.query(
      'DELETE FROM user_blocks WHERE blocker_id = $1 AND blocked_id = $2 RETURNING id',
      [req.user.id, blockedId]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Not blocked' });
    invalidateBlockCache(req.user.id, blockedId);
    const io = req.app.get('io');
    if (io) {
      io.to(`user:${blockedId}`).emit('unblocked_by', { userId: req.user.id });
      io.to(`user:${req.user.id}`).emit('unblocked_by', { userId: blockedId });
    }
    res.json({ message: 'User unblocked' });
  } catch (err) {
    console.error('Unblock user error:', err);
    res.status(500).json({ error: 'Failed to unblock user' });
  }
});

module.exports = router;
module.exports.__test = {
  VALID_CONTENT_TYPES,
  VALID_REASONS,
  REPORTS_PER_HOUR,
  REPORT_ACCEPTED,
  blockProbeBudget,
  resetBlockProbeBudget: () => blockProbeBudget.reset(),
  BLOCK_PROBE_HOURLY,
  BLOCK_PROBE_DAILY,
};
