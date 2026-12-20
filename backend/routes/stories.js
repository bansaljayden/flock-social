// Stories from friends and flock mates. image_url may only be a data: URL: a remote one could
// change after we screened it.
const express = require('express');
const { body, param, query, validationResult } = require('express-validator');
const { authenticate } = require('../middleware/auth');
const pool = require('../config/database');
// Shape before content — see validators/shape.js.
const { freeText, scalarOnly } = require('../validators/shape');
// The story visibility predicate. See the GET handler for why it is not written
// out here, and utils/relationships.js for what each argument decides.
const { storyVisibilitySql } = require('../utils/relationships');
// Called through the module object rather than destructured on purpose.
const moderation = require('../utils/moderation');
// The stored data: URL's MIME is re-typed from the sniffed bytes before the
// INSERT — the declared prefix is a client claim, and the format regex below
// only ever reads that claim. The same call also removes the EXIF/XMP/IPTC
// blocks, which on a phone photo carry a GPS fix. One byte-typer and one
// stripper, defined in sockets/handlers.js and shared with both chat
// transports; never re-implement either here.
const { sanitizeStoredImage } = require('../sockets/handlers');
const { waitPhrase, refusalBody } = require('../utils/retryAfter');

const router = express.Router();

router.use(authenticate);

// stories.id and users.id are int4 columns. Anything outside the range names no
// row, and letting it reach Postgres turns a bad request into a 500.
const INT4_MAX = 2147483647;

// If stories ever move to hosted URLs, this can go back up.
const DEFAULT_FEED_LIMIT = 30;
const MAX_FEED_LIMIT = 50;

const MAX_CAPTION_LENGTH = 300;

// Matches the avatar ceiling in routes/users.js, for the same reason: a stored
// data URL is re-sent in full on every feed read. express.json caps the whole
// body at 1mb, so this also keeps a legitimate post from dying as a bare 413.
const MAX_IMAGE_DATA_URL_BYTES = 700 * 1024;

// This sentence was reported as a straight contradiction — it said "under about
// 500 KB" while the line below enforced 700 KB — and it is worth recording that
// it was NOT one, because the obvious fix is actively harmful. The two numbers
// are in different units. The ceiling is on the base64 DATA URL, and base64
// inflates by 4/3; the user picks a PHOTO. Quote 700 to them and a person with
// a 700 KB photo does exactly what they were told, encodes to ~933 KB, and is
// refused a second time by the same message. routes/users.js runs the identical
// convention for avatars (600 KB enforced, "about 400 KB" advertised).
const DATA_URL_PREFIX_BYTES = 'data:image/jpeg;base64,'.length; // the longest we accept
const ADVERTISED_PHOTO_KB =
  Math.floor(Math.floor((MAX_IMAGE_DATA_URL_BYTES - DATA_URL_PREFIX_BYTES) / 4) * 3 / 1024 / 50) * 50;
const IMAGE_TOO_LARGE_MESSAGE =
  `That photo is too large to post. Please pick a smaller one (under about ${ADVERTISED_PHOTO_KB} KB).`;

// Enforced in SQL, not in a Map: an in-memory counter resets on every deploy and does not
// exist on the other instance.
const STORIES_PER_HOUR = 5;
const MAX_ACTIVE_STORIES = 10;

// stories.created_at and stories.expires_at are `TIMESTAMP`, timestamp WITHOUT
// time zone (migrations/000_bootstrap.sql). node-postgres parses that type by
// building a Date out of the LOCAL calendar fields, because a naive timestamp
// carries no offset for it to honour. So `new Date(row.hour_frees_at)` in
// storyLimitRefusal below was not reading the instant the database meant: it
// was reading those digits as the app process's wall clock. Measured with the
// driver's own parser, `2026-08-26 14:00:00` comes back as 18:00Z under
// TZ=America/New_York.
//
// Do not "simplify" either cast away. __tests__/storiesEndToEnd.test.js fails
// if a bare timestamp reaches the driver on either leg.
const STORY_LIMIT_STATE_SQL = `
  SELECT
    COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '1 hour')::int AS last_hour,
    COUNT(*) FILTER (WHERE expires_at > NOW())::int AS active,
    ((SELECT created_at FROM stories
       WHERE user_id = $1 AND created_at > NOW() - INTERVAL '1 hour'
       ORDER BY created_at ASC
       OFFSET GREATEST(
         (SELECT COUNT(*)::int FROM stories
           WHERE user_id = $1 AND created_at > NOW() - INTERVAL '1 hour') - $2::int, 0)
       LIMIT 1) + INTERVAL '1 hour')::timestamptz AS hour_frees_at,
    -- A different clock entirely: this leg frees when the earliest LIVE story
    -- expires, which with a 24-hour format can be most of a day away.
    (SELECT MIN(expires_at) FROM stories
      WHERE user_id = $1 AND expires_at > NOW())::timestamptz AS active_frees_at
  FROM stories WHERE user_id = $1`;

function storyLimitRefusal(res, row, overHour, overActive) {
  const at = (value) => (value ? new Date(value).getTime() - Date.now() : 0);
  // When both hold, the wait is the later of the two: clearing one leaves the
  // other still refusing.
  if (overActive && overHour) {
    const ms = Math.max(at(row.active_frees_at), at(row.hour_frees_at));
    return refusalBody(res, ms,
      `You have ${MAX_ACTIVE_STORIES} stories live and you have posted ${STORIES_PER_HOUR} in the last hour. The next slot opens ${waitPhrase(ms)}, or delete one to post now.`);
  }
  if (overActive) {
    const ms = at(row.active_frees_at);
    return refusalBody(res, ms,
      `You have ${MAX_ACTIVE_STORIES} stories live, which is the most at once. The oldest expires ${waitPhrase(ms)}, or delete one to post now.`);
  }
  const ms = at(row.hour_frees_at);
  return refusalBody(res, ms,
    `You have posted ${STORIES_PER_HOUR} stories in the last hour, which is the most per hour. You can post again ${waitPhrase(ms)}.`);
}

// accepts arbitrary trailing junk after the payload, which is a place to park
// markup that some future consumer renders.
const IMAGE_DATA_URL = /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

//                   Deleting it would erase the only copy of the content a
//                   moderator is being asked to judge. Known limit: once that
//                   report is resolved or dismissed, the row purges after the
//                   grace window like any other — so the ONE-YEAR preservation
//                   that 18 U.S.C. § 2258A(h) attaches to content behind a
//                   CyberTipline report cannot rest on this table (nor can it
//                   survive the author deleting their account, which cascades
//                   this row away regardless of report status). The control
//                   that satisfies § 2258A(h) is MODERATION-LEGAL.md step 2:
//                   export the evidence out of the database BEFORE resolving
//                   the report or touching the account.
const PURGE_BATCH = 500;
const MAX_PURGE_GRACE_HOURS = 30 * 24;
const PURGE_GRACE_HOURS = (() => {
  const raw = parseInt(process.env.STORY_RETENTION_GRACE_HOURS, 10);
  if (!Number.isInteger(raw)) return 24;
  return Math.min(Math.max(raw, 0), MAX_PURGE_GRACE_HOURS);
})();

async function purgeExpiredStories(batch = PURGE_BATCH) {
  const result = await pool.query(
    `DELETE FROM stories
      WHERE id IN (
        SELECT s.id FROM stories s
         WHERE s.expires_at <= NOW()
           AND s.expires_at <= NOW() - ($1::int * INTERVAL '1 hour')
           AND NOT EXISTS (
             SELECT 1 FROM content_reports r
              WHERE r.content_type = 'story'
                AND r.content_id = s.id
                AND r.status IN ('open', 'under_review')
           )
         ORDER BY s.expires_at
         LIMIT $2::int
         FOR UPDATE SKIP LOCKED
      )`,
    [PURGE_GRACE_HOURS, batch]
  );
  return result.rowCount || 0;
}

// This used to hang off ONE thing: somebody reading the feed. The reasoning was
// "there is no scheduler in this app (routes/users.js says the same about ban
// tombstones), so the purge hangs off the one thing that reliably happens to
// stories". Both halves of that sentence are now false, and together they left
// the deletion promise unenforceable in production:
//
//   * READING THE FEED IS NOT A THING THAT HAPPENS. The product decision of
//     2026-08-14 is that stories never get a UI, and it held: `getStories` in
//     frontend/src/services/api.js has zero callers, App.js holds no story
//     state, no story screen and no call to it, and routes/admin.js's takedown
//     map cites that absence as the reason a story takedown tells nobody. So
//     GET /api/stories is a door the launch client never opens, which made this
//     purge unreachable code on every deployed instance. POST is not:
//     routes/users.js's data export says it outright ("No UI can create a story
//     (server-only by decision), but the API can"), and server.js's
//     KEEP_DEMO_STORIES refresh writes to this table directly. Rows can exist.
//
//     That is the whole privacy promise inverted. "Stories last 24 hours" was
//     true of the VIEW, because every read path filters expires_at in SQL, and
//     false of the ROW, which is the case the comment above this one says must
//     not happen: photos, posted by minors, held forever, a `SELECT *` away.
//
// Fire-and-forget, at most once an hour per process, so it can never add
// latency to a request or turn a cleanup failure into a failed one.
const PURGE_INTERVAL_MS = 60 * 60 * 1000;
let lastPurgeAt = Date.now();

function maybePurgeStories(now = Date.now()) {
  if (now - lastPurgeAt < PURGE_INTERVAL_MS) return false;
  lastPurgeAt = now;
  purgeExpiredStories().catch((err) => {
    console.error('[stories] retention purge failed:', err.message);
  });
  return true;
}

// GET /api/stories — live stories from friends and flock mates only
router.get('/',
  [
    // `checkFalsy`, not the bare `.optional()`.
    scalarOnly(query('limit').optional({ checkFalsy: true }), 'limit')
      .isInt({ min: 1, max: MAX_FEED_LIMIT })
      .withMessage(`Ask for between 1 and ${MAX_FEED_LIMIT} stories at a time`),
    // The upper bound is not decoration.
    scalarOnly(query('offset').optional({ checkFalsy: true }), 'offset')
      .isInt({ min: 0, max: INT4_MAX })
      .withMessage('That page of stories does not exist'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const limit = parseInt(req.query.limit, 10) || DEFAULT_FEED_LIMIT;
      const offset = parseInt(req.query.offset, 10) || 0;

      // "Can this account see that story?" — ONE definition, in
      // utils/relationships.js, shared with the report gate in
      // routes/moderation.js. This route used to carry its own copy, and the
      // copies had already drifted: the report gate had lost the see-your-own-
      // post clause, so reporting your OWN story answered "content could not be
      // found". With two blocks of literal SQL there was no way to tell which
      // differences were deliberate, which is why the differences are named
      // arguments now.
      const result = await pool.query(
        `SELECT s.id, s.user_id, s.image_url, s.caption,
                s.created_at::timestamptz AS created_at,
                s.expires_at::timestamptz AS expires_at,
                u.name AS user_name, u.profile_image_url
         FROM stories s
         JOIN users u ON u.id = s.user_id
         WHERE ${storyVisibilitySql({ viewer: '$1', authorAlias: 'u' })}
         ORDER BY s.created_at DESC
         LIMIT $2 OFFSET $3`,
        [req.user.id, limit, offset]
      );

      // Group stories by user, newest poster first.
      const byUser = new Map();
      for (const row of result.rows) {
        if (!byUser.has(row.user_id)) {
          byUser.set(row.user_id, {
            user_id: row.user_id,
            user_name: row.user_name,
            profile_image_url: row.profile_image_url,
            stories: [],
          });
        }
        byUser.get(row.user_id).stories.push({
          id: row.id,
          image_url: row.image_url,
          caption: row.caption,
          created_at: row.created_at,
          expires_at: row.expires_at,
        });
      }

      // routes/admin.js already sets exactly this on GET /reports/:id/image,
      // which serves THE SAME BYTES to one moderator. The feed hands them to
      // everyone the author is friends with, and did not. The launch client is
      // a Capacitor web view, so "the cache" is NSURLCache writing an
      // authenticated JSON body into the app container, where it outlives the
      // expiry the feed itself enforces in SQL.
      res.set('Cache-Control', 'no-store, private');
      res.json({ story_groups: [...byUser.values()] });

      // Retention, after the response and never able to affect it.
      maybePurgeStories();
    } catch (err) {
      console.error('Stories fetch error:', err);
      // The purge above runs after the response is on the wire.
      if (res.headersSent) return;
      res.status(500).json({ error: 'Failed to fetch stories' });
    }
  }
);

// POST /api/stories — post a story
router.post('/',
  [
    body('image_url')
      .isString().withMessage('A photo is required')
      .bail()
      .matches(IMAGE_DATA_URL).withMessage('That photo could not be posted. Stories take JPEG, PNG or WebP images.'),
    // image_url above is safe already: .isString() is itself a shape check and rejects an
    // array outright.
    freeText(body('caption').optional({ checkFalsy: true }), 'caption')
      .isLength({ max: MAX_CAPTION_LENGTH })
      .withMessage(`Captions are limited to ${MAX_CAPTION_LENGTH} characters`),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const { image_url } = req.body;
      const caption = req.body.caption || null;

      // Length is checked against the ENCODED string because that is what gets
      // stored and re-sent on every feed read.
      if (Buffer.byteLength(image_url, 'utf8') > MAX_IMAGE_DATA_URL_BYTES) {
        return res.status(400).json({ error: IMAGE_TOO_LARGE_MESSAGE });
      }

      // Text screen (Apple 1.2) before anything is stored.
      if (moderation.rejectIfProfane(res, caption)) return;

      // The authoritative check is the guarded INSERT below; this one only spares the
      // expensive call.
      const recent = await pool.query(STORY_LIMIT_STATE_SQL, [req.user.id, STORIES_PER_HOUR]);
      const overHour = recent.rows[0].last_hour >= STORIES_PER_HOUR;
      const overActive = recent.rows[0].active >= MAX_ACTIVE_STORIES;
      if (overHour || overActive) {
        return res.status(429).json(storyLimitRefusal(res, recent.rows[0], overHour, overActive));
      }

      // Image screen — FAIL CLOSED.
      let verdict;
      try {
        verdict = await moderation.moderateImage(image_url, { userId: req.user.id });
      } catch (modErr) {
        console.error('🛡️ Story image moderation threw, rejecting (fail-closed):', modErr.message);
        verdict = { allowed: false, reason: 'moderation_error' };
      }
      if (!verdict || !verdict.allowed) {
        return res.status(400).json({
          error: moderation.imageRejectionMessage(verdict),
          moderation: verdict ? verdict.reason : 'moderation_error',
        });
      }

      // A story hidden by a moderator still counts against the active cap: a takedown
      // must not hand the poster a free slot.
      const result = await pool.query(
        `INSERT INTO stories (user_id, image_url, caption, expires_at)
         SELECT $1::int, $2::text, $3::text, NOW() + INTERVAL '24 hours'
          WHERE (SELECT COUNT(*) FROM stories
                  WHERE user_id = $1 AND created_at > NOW() - INTERVAL '1 hour') < $4::int
            AND (SELECT COUNT(*) FROM stories
                  WHERE user_id = $1 AND expires_at > NOW()) < $5::int
         RETURNING id, user_id, caption,
                   created_at::timestamptz AS created_at,
                   expires_at::timestamptz AS expires_at`,
        [req.user.id,
          // Re-typed from the sniffed bytes and stripped of metadata
          // (sanitizeStoredImage): the stored payload is the screened one with its EXIF,
          // XMP and IPTC segments removed.
          sanitizeStoredImage(image_url),
          caption, STORIES_PER_HOUR, MAX_ACTIVE_STORIES]
      );

      if (result.rows.length === 0) {
        // The guarded INSERT is the authoritative check and it answers with a row count,
        // not with a reason, so re-read which of the two ceilings holds.
        const state = await pool.query(STORY_LIMIT_STATE_SQL, [req.user.id, STORIES_PER_HOUR]);
        const row = state.rows[0] || {};
        return res.status(429).json(storyLimitRefusal(
          res, row, row.last_hour >= STORIES_PER_HOUR, row.active >= MAX_ACTIVE_STORIES
        ));
      }

      res.status(201).json({ story: result.rows[0] });

      // Retention, after the response and never able to affect it.
      maybePurgeStories();
    } catch (err) {
      console.error('Create story error:', err);
      if (res.headersSent) return;
      res.status(500).json({ error: 'Failed to post story' });
    }
  }
);

// DELETE /api/stories/:id — remove your own story
router.delete('/:id',
  [param('id').isInt({ min: 1, max: INT4_MAX })],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: 'Invalid story id' });
      }
      const storyId = parseInt(req.params.id, 10);

      // The report check is a predicate INSIDE the delete rather than a separate SELECT
      // before it.
      const deleted = await pool.query(
        `DELETE FROM stories
          WHERE id = $1 AND user_id = $2
            AND NOT EXISTS (
              SELECT 1 FROM content_reports r
               WHERE r.content_type = 'story' AND r.content_id = $1
                 AND r.status IN ('open', 'under_review')
            )
          RETURNING id`,
        [storyId, req.user.id]
      );
      if (deleted.rows.length > 0) {
        res.json({ message: 'Story removed' });
        maybePurgeStories();
        return;
      }

      // The delete matched nothing, which means one of: no such story, not the caller's,
      // or the evidence guard held.
      const retired = await pool.query(
        `UPDATE stories
            SET expires_at = CASE WHEN expires_at > NOW() THEN NOW() ELSE expires_at END
          WHERE id = $1 AND user_id = $2
          RETURNING id`,
        [storyId, req.user.id]
      );
      if (retired.rows.length === 0) {
        return res.status(404).json({ error: 'Story not found' });
      }

      res.json({ message: 'Story removed' });

      // The branch that most needs the purge to be real.
      maybePurgeStories();
    } catch (err) {
      console.error('Delete story error:', err);
      if (res.headersSent) return;
      res.status(500).json({ error: 'Failed to remove story' });
    }
  }
);

module.exports = router;

// A REAL export, not a test hook.
module.exports.purgeExpiredStories = purgeExpiredStories;

// Exposed for __tests__/storiesFlow.test.js. A property on the router changes
// nothing about the mount in server.js (same pattern as routes/moderation.js).
module.exports.__test = {
  purgeExpiredStories,
  maybePurgeStories,
  setLastPurgeAt: (t) => { lastPurgeAt = t; },
  PURGE_BATCH,
  PURGE_GRACE_HOURS,
  PURGE_INTERVAL_MS,
  STORIES_PER_HOUR,
  MAX_ACTIVE_STORIES,
  MAX_FEED_LIMIT,
  DEFAULT_FEED_LIMIT,
  MAX_CAPTION_LENGTH,
  MAX_IMAGE_DATA_URL_BYTES,
  ADVERTISED_PHOTO_KB,
  IMAGE_TOO_LARGE_MESSAGE,
  IMAGE_DATA_URL,
};
