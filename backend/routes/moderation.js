//   POST   /api/reports            — report content or a user
//   GET    /api/blocks             — list users I've blocked
//   POST   /api/blocks/:userId     — block a user (mutual invisibility)
//   DELETE /api/blocks/:userId     — unblock
const express = require('express');
const { body, param, validationResult } = require('express-validator');
const pool = require('../config/database');
const { authenticate } = require('../middleware/auth');
const { invalidateBlockCache } = require('../utils/blocks');
// Shape before content — see validators/shape.js.
const { scalarOnly, freeText } = require('../validators/shape');
// The story feed's visibility rule, defined once. The report gate below used to
// carry its own copy, which had already drifted from routes/stories.js — see
// the long note on storyVisibilitySql for which differences are deliberate.
const { storyVisibilitySql } = require('../utils/relationships');
// Per-user probe budget, the same primitive routes/users.js and routes/friends.js
// ration their directory answers with. See blockProbeBudget below.
const { createUserBudget } = require('../utils/probeBudget');

const router = express.Router();
router.use(authenticate);

const INT4_MAX = 2147483647;

// 'guest_rsvp' was accepted here and mapped in admin.js, but the
// content_reports.content_type CHECK constraint still listed only six types
// (last set in migration 003), so every guest RSVP report passed validation,
// passed the visibility gate, and then died on the INSERT as a 23514 — served
// to the reporter as `500 Failed to submit report`. Migration 016 widens the
// constraint (this line said 015 for a while; 015 is the password reset, and
// pointing a maintainer at the wrong file is how the next drift gets missed);
// __tests__/safetyFlow.test.js now diffs this array against the
// migration text so the two can never drift apart again. If you add a type
// here, add a migration in the same commit.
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

// POST /api/reports — file a report against content or a user.
router.post('/reports',
  [
    scalarOnly(body('content_type'), 'content type').isIn(VALID_CONTENT_TYPES).withMessage('Invalid content type'),
    scalarOnly(body('reason'), 'reason').isIn(VALID_REASONS).withMessage('Invalid reason'),
    // .toInt() makes the comparison mean what it reads as.
    scalarOnly(body('content_id').optional({ values: 'null' }), 'content id').isInt({ min: 1, max: 2147483647 }).withMessage('Invalid content id').toInt(),
    scalarOnly(body('reported_user_id').optional({ values: 'null' }), 'user id').isInt({ min: 1, max: 2147483647 }).withMessage('Invalid user id').toInt(),
    // `details` is free text a reporter types and a moderator reads in the
    // console; as an array it kept its markup past stripHtml and was stored.
    freeText(body('details').optional(), 'details').isLength({ max: 1000 }),
  ],
  async (req, res) => {
    try {
      // Reporting abuse is an App Review 1.2 obligation and the budget must only be spent
      // on real reports — validate first, meter second.
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });

      const { content_type, content_id, reported_user_id, reason, details } = req.body;

      // Both ids are optional for good reasons (a profile report has no
      // content_id, a guest RSVP report has no account behind it), but with
      // NEITHER present every check below is skipped, because each one is
      // conditional on one of the two. `{"content_type":"profile",
      // "reason":"spam"}` used to be filed as a row that is unactionable in
      // every direction: 'hide' refuses (no content), 'ban' refuses (nobody
      // named), and dismiss is the only move. Ten an hour per account in a
      // LIMIT 200 queue was a cheap way to push real reports off the bottom.
      if (!content_id && !reported_user_id) {
        return res.status(400).json({ error: 'A report has to name the message or the person it is about.' });
      }

      // `{"content_type":"profile","reason":"spam","reported_user_id":<me>}` is the
      // cheapest actionable-looking payload in the app.
      if (reported_user_id && reported_user_id === req.user.id) {
        return res.status(400).json({ error: 'You cannot report yourself' });
      }

      if (!allowReport(req.user.id)) {
        return res.status(429).json({ error: 'You have filed a lot of reports recently. Try again in a little while.' });
      }

      // The author the content row resolves to, carried out of the block so the INSERT
      // can name them when the client could not (see there).
      let contentAuthorId = null;
      if (content_id) {
        let row = null;
        // 'flock_message' is the validated type name — checking 'message' here
        // made every legitimate group-chat report 400 as "not found"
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
          // A guest RSVP is only visible to accepted members of its flock, so
          // only they may report it. sender_id stays NULL: there is no Flock
          // account behind a guest, which also means a reported_user_id sent
          // alongside this type correctly fails the author check below.
          const r = await pool.query(
            `SELECT NULL::int AS sender_id, COALESCE(gr.is_hidden, false) AS is_hidden FROM guest_rsvps gr
             JOIN flock_members fm ON fm.flock_id = gr.flock_id AND fm.user_id = $2 AND fm.status = 'accepted'
             WHERE gr.id = $1`,
            [content_id, req.user.id]
          );
          row = r.rows[0] || null;
        } else if (content_type === 'story') {
          // Same visibility predicate as the story feed — a bare id lookup let any user
          // probe/report stories they could never see.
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
        // `!= null` rather than a truthy test: a guest RSVP resolves sender_id
        // to NULL because there is no Flock account behind a guest, and reading
        // "no author" as "the author is me" would take the only takedown path
        // for an abusive guest name back off the board — the exact outage
        // migration 016 was written to end.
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

      // While their earlier report is still unhandled, answer the same success without a
      // second row or a second alert.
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
           LIMIT 1`,
          [req.user.id, content_type, content_id || null, reportedId]
        );
        if (dupe.rows.length > 0) {
          // A message written since the first report is added to it. The block
          // that follows deletes the request, and this is the only copy.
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
          // The author-mismatch check above already holds the two consistent when both
          // are present; a guest row resolves to null.
          [req.user.id, reportedId, content_type, content_id || null, reason, [details, evidence].filter(Boolean).join('\n\n') || null]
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

// GET /api/blocks — users the current user has blocked.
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

// POST /api/blocks/:userId — block a user.
function badId(req, res) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    res.status(400).json({ error: 'Invalid user id' });
    return true;
  }
  return false;
}

// This route answers the same question GET /api/users/:id/card and
// POST /api/friends/request answer, "is there an account behind this id", and
// it was the last one in the backend answering it for free. It ran
// `SELECT id FROM users WHERE id = $1` and branched: 201 "User blocked" for a
// real id, 404 "User not found" for a made-up one. users.id is a SERIAL, so
// that is a walkable integer space, and the only ceiling in front of it was the
// generic apiLimiter at 3000 requests per 15 minutes, i.e. 12,000 an hour. The
// side effect landed in the CALLER'S OWN block list, which DELETE
// /api/blocks/:userId removes again, so a walk was repeatable and left no trace
// on the accounts it found. It also confirmed BANNED accounts, which
// GET /:id/card deliberately hides.
const BLOCK_PROBE_HOURLY = 60;
const BLOCK_PROBE_DAILY = 150;
const blockProbeBudget = createUserBudget({ name: 'block-probe', hourly: BLOCK_PROBE_HOURLY, daily: BLOCK_PROBE_DAILY });

router.post('/blocks/:userId', [param('userId').isInt({ min: 1, max: INT4_MAX })], async (req, res) => {
  try {
    if (badId(req, res)) return;
    const blockedId = parseInt(req.params.userId, 10);
    if (blockedId === req.user.id) return res.status(400).json({ error: 'You cannot block yourself' });

    // The single response for "nothing here".
    const miss = () => res.status(404).json({ error: 'User not found' });

    // Runs FIRST because it reads the caller's OWN rows and therefore carries no
    // directory information: it decides whether this call is a probe at all.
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

    // A data-modifying CTE makes both halves one statement, so they commit
    // together or not at all, and a failure now reaches the catch below and
    // answers 500 instead of reporting a block it only half performed. It also
    // keeps the work on pool.query rather than a pool.connect() client, which
    // matters because the DROP/TRUNCATE pool guard only wraps pool.query.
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

    // The 30s block cache must not outlive the block itself — live location/
    // typing events check the cached variant.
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

// DELETE /api/blocks/:userId — unblock.
router.delete('/blocks/:userId', [param('userId').isInt({ min: 1, max: INT4_MAX })], async (req, res) => {
  try {
    if (badId(req, res)) return;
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
// Exposed for __tests__/safetyFlow.test.js. A property on the router changes
// nothing about the mount in server.js (same pattern as checkin.js/safety.js).
module.exports.__test = {
  VALID_CONTENT_TYPES,
  VALID_REASONS,
  REPORTS_PER_HOUR,
  REPORT_ACCEPTED,
  // The block probe budget is process-wide in-memory state, so a suite needs a way to
  // start each case from a clean allowance and to read what a call actually consumed.
  blockProbeBudget,
  resetBlockProbeBudget: () => blockProbeBudget.reset(),
  BLOCK_PROBE_HOURLY,
  BLOCK_PROBE_DAILY,
};
