const express = require('express');
const pool = require('../config/database');
const { authenticate } = require('../middleware/auth');
// the venue half of the same idea. Both room names are defined in
// sockets/handlers.js and neither is built by string interpolation here — a
// route that spells a room name itself is how the two halves drift.
const { emitToFlockMembers, emitToVenueContentViewers } = require('../sockets/handlers');
// One definition of "this report has a federal reporting duty behind it",
// shared with the alert path. See the note on the export in that file.
const { isChildSafetyReason, CHILD_SAFETY_DOC } = require('../services/moderationAlerts');
const emailService = require('../services/emailService');
// The age gate's own arithmetic, so "is this person a minor" means the same
// thing on the moderation queue as it does at signup.
const { ageFromDob } = require('../utils/age');
// The content types a plan delete keeps a copy of (migration 110): where the
// evidence readers look once the live row is gone.
const { PRESERVED_CONTENT_TYPES } = require('../utils/reportEvidence');
// This is where it becomes visible.
const { pushDeliveryStats, isPushConfigured } = require('../services/pushHelper');

const router = express.Router();
router.use(authenticate);

// Every id this router takes names a SERIAL (int4) primary key.
const INT4_MAX = 2147483647;

function serialId(raw) {
  const s = String(raw);
  if (!/^\d+$/.test(s)) return null;
  const n = parseInt(s, 10);
  return n >= 1 && n <= INT4_MAX ? n : null;
}

// pagination bounds for the queue. Digits-only for the same reason
// serialId is — anything else is refused rather than coerced, because these two
// numbers are INTERPOLATED into LIMIT/OFFSET rather than bound. Interpolation
// is deliberate, not an oversight: __tests__/adminEvidence.test.js pins a
// literal `LIMIT <digits>` onto every admin list query precisely so a missing
// ceiling is visible in the SQL text, and a bound $n would blind that pin. The
// value that reaches the template is a Number produced by this parse and range
// check, never the request string — same discipline as FULL_TEXT_MAX above.
function pageParam(raw, { dflt, min, max }) {
  if (raw === undefined) return dflt;
  const s = String(raw);
  if (!/^\d+$/.test(s)) return null;
  const n = parseInt(s, 10);
  return n >= min && n <= max ? n : null;
}

const QUEUE_LIMIT_DEFAULT = 200;
const QUEUE_LIMIT_MAX = 1000;
const QUEUE_OFFSET_MAX = 1000000;

// `!req.user` is not defensive decoration.
const { validPlaceId, isKnownVenue } = require('../utils/places');
const { nfcTagSig } = require('./checkin');

function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
}
router.use(requireAdmin);

//   GET    /whoami     who is asking, and for a key, when it expires
//   POST   /keys       mints a key: a signed-in session only, never a key. The
//                      key is in this answer and in no other. From a session
//                      that signed in within ADMIN_KEY_MINT_FRESH_SECONDS it
//                      works at once (201); from an older one it is pending
//                      (202) until the owner taps Approve in the email this
//                      sends (routes/keyApproval.js).
const adminKeys = require('../middleware/adminKeys');
const adminKeyMail = require('../services/adminKeyMail');

router.get('/whoami', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const viaKey = req.authVia === 'admin_key' && !!req.adminKey;
  const key = viaKey
    ? {
      id: req.adminKey.id,
      name: req.adminKey.name,
      scopes: req.adminKey.scopes,
      createdAt: new Date(req.adminKey.createdAt).toISOString(),
      expiresAt: new Date(req.adminKey.expiresAt).toISOString(),
      daysLeft: Math.max(0, Math.floor((new Date(req.adminKey.expiresAt).getTime() - Date.now()) / 86400000)),
    }
    : null;
  res.json({
    authVia: viaKey ? 'admin_key' : 'session',
    user: { id: req.user.id, name: req.user.name, role: req.user.role },
    key,
  });
});

router.post('/keys', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    if (req.authVia !== 'session') {
      return res.status(403).json({ error: 'An admin key is minted from a signed-in browser. A key cannot mint another.' });
    }
    const parsed = adminKeys.readMintBody(req.body);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const fresh = adminKeys.isFreshSession(req);
    const freshMinutes = Math.round(adminKeys.ADMIN_KEY_MINT_FRESH_SECONDS / 60);
    if (!fresh && !emailService.isMailableAddress(req.user.email)) {
      return res.status(403).json({
        error: `Sign in again first. This session signed in more than ${freshMinutes} minutes ago, so its key would wait for approval by email, and this account has no address an email can reach.`,
        signInAgain: true,
      });
    }
    const out = await adminKeys.mintAdminKey(req.user, { ...parsed, fresh, ip: req.ip });
    if (out.tooMany) {
      return res.status(409).json({ error: `This account already holds ${adminKeys.ADMIN_KEY_ACTIVE_MAX} live keys. Revoke one on the dashboard first.` });
    }
    if (out.tooManyPending) {
      return res.status(409).json({ error: `${adminKeys.ADMIN_KEY_PENDING_MAX} keys are already waiting for approval. Approve or revoke them from their emails first, or wait for their links to run out.` });
    }
    const meta = adminKeys.keyMetadata(out.row);
    const mail = { to: req.user.email, name: req.user.name, keyName: meta.name, expiresAt: meta.expiresAt, ip: req.ip, at: meta.createdAt };
    if (!fresh) {
      // The approval email is the only way this key ever works, so a key whose
      // email did not go out is undone rather than handed out dead.
      const sent = await adminKeyMail.notify(
        adminKeyMail.sendKeyApproval,
        { ...mail, token: out.approvalToken, minutes: adminKeys.ADMIN_KEY_APPROVAL_MINUTES },
        'approve a key'
      );
      if (!sent || !sent.sent) {
        await adminKeys.discardPendingKey(meta.id);
        return res.status(503).json({
          error: `The approval email could not be sent, so no key was made. Try again in a few minutes, or mint within ${freshMinutes} minutes of signing in, which needs no email.`,
        });
      }
      // A line in the server log for every key made, never the key itself.
      console.log(`[admin-key] key ${meta.id} ("${meta.name}") minted by user ${req.user.id} from ${req.ip}, pending approval by email until ${meta.approvalExpiresAt}`);
      return res.status(202).json({
        key: out.key,
        ...meta,
        pending: true,
        approval: { sentTo: emailService.maskAddress(req.user.email), expiresAt: meta.approvalExpiresAt },
        shownOnce: true,
      });
    }
    console.log(`[admin-key] key ${meta.id} ("${meta.name}") minted by user ${req.user.id} from ${req.ip}, expires ${meta.expiresAt}`);
    await adminKeyMail.notify(adminKeyMail.sendKeyMinted, mail, 'key made');
    return res.status(201).json({ key: out.key, ...meta, pending: false, shownOnce: true });
  } catch (err) {
    console.error('[admin] minting an admin key failed:', err.message);
    return res.status(500).json({ error: 'Server error' });
  }
});

router.get('/keys', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    if (req.authVia !== 'session') {
      return res.status(403).json({ error: 'Listing keys takes a signed-in session. A key cannot list keys.' });
    }
    const keys = await adminKeys.listAdminKeys();
    return res.json({ keys, limit: adminKeys.ADMIN_KEY_LIST_LIMIT });
  } catch (err) {
    console.error('[admin] listing admin keys failed:', err.message);
    return res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/keys/:id', async (req, res) => {
  try {
    const id = serialId(req.params.id);
    if (!id) return res.status(404).json({ error: 'Key not found' });
    let via;
    if (req.authVia === 'admin_key') {
      if (!req.adminKey || req.adminKey.id !== id) return res.status(403).json({ error: adminKeys.KEY_WORDS.notSelf });
      via = 'key';
    } else if (req.authVia === 'session') {
      via = 'session';
    } else {
      return res.status(403).json({ error: 'Revoking a key takes a signed-in session, or the key itself.' });
    }
    const out = await adminKeys.revokeAdminKey(id, via);
    if (!out) return res.status(404).json({ error: 'Key not found' });
    if (!out.already) {
      console.log(`[admin-key] key ${id} revoked by ${via === 'key' ? 'itself' : `user ${req.user.id}`} from ${req.ip}`);
      await adminKeyMail.notify(adminKeyMail.sendKeyRevoked, {
        to: out.owner.email, name: out.owner.name, keyName: out.key.name, ip: req.ip, at: out.key.revokedAt, via,
      }, 'key revoked');
    }
    return res.json({ revoked: true, alreadyRevoked: out.already, key: out.key });
  } catch (err) {
    console.error('[admin] revoking an admin key failed:', err.message);
    return res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/admin/waitlist/announce  { dry_run?: true }
const WAITLIST_ANNOUNCE_BATCH = 100;
// The row that tipped it keeps its stamp like the others: it is exactly as likely to have
// been accepted as they are.
const WAITLIST_ANNOUNCE_UNKNOWN_LIMIT = 3;
router.post('/waitlist/announce', async (req, res) => {
  try {
    const emailService = require('../services/emailService');
    const dryRun = req.body && req.body.dry_run === true;

    const stats = await pool.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE converted_user_id IS NOT NULL)::int AS converted,
              COUNT(*) FILTER (WHERE announced_at IS NOT NULL)::int AS announced,
              COUNT(*) FILTER (WHERE announced_at IS NULL AND converted_user_id IS NULL)::int AS pending
         FROM waitlist`
    );
    const summary = stats.rows[0] || { total: 0, converted: 0, announced: 0, pending: 0 };

    if (dryRun) {
      return res.json({ dry_run: true, ...summary });
    }

    // A launch mail whose button opens anything but the App Store listing is the wrong
    // mail for an iOS launch.
    const launchUrl = emailService.waitlistLaunchUrl();
    if (!/^https:\/\/apps\.apple\.com\//.test(launchUrl)) {
      return res.status(409).json({
        error: 'The launch email\'s button would not open the App Store listing (APP_STORE_URL overrides it with something else). Fix the link and try again.',
      });
    }

    let claimed = 0;
    let sent = 0;
    let suppressed = 0;
    let failed = 0;
    let unknown = 0;
    const unknownIds = [];
    // A refusal or a suppressed address does not reset it, because neither shows that the
    // provider is taking mail.
    let unknownSinceSent = 0;
    let stoppedEarly = false;
    let after = 0;
    while (claimed < WAITLIST_ANNOUNCE_BATCH) {
      const claim = await pool.query(
        `UPDATE waitlist SET announced_at = NOW()
          WHERE id = (SELECT id FROM waitlist
                       WHERE announced_at IS NULL AND converted_user_id IS NULL AND id > $1
                       ORDER BY id
                       LIMIT 1
                       FOR UPDATE SKIP LOCKED)
          RETURNING id, email`,
        [after]
      );
      const row = claim.rows[0];
      if (!row) break;
      claimed += 1;
      after = row.id;
      const outcome = await emailService.sendWaitlistLaunchEmail({ to: row.email });
      if (outcome.sent) {
        sent += 1;
        unknownSinceSent = 0;
      } else if (outcome.suppressed || (outcome.refused && outcome.error === 'invalid recipient')) {
        suppressed += 1;
      } else if (outcome.skipped || outcome.refused) {
        await pool.query('UPDATE waitlist SET announced_at = NULL WHERE id = $1', [row.id]);
        failed += 1;
      } else {
        unknown += 1;
        unknownIds.push(row.id);
        unknownSinceSent += 1;
        console.warn(`[admin] waitlist #${row.id}: the launch email's outcome is unknown (${outcome.error || 'no result'}). It stays marked announced, so it is not sent again.`);
        if (unknownSinceSent >= WAITLIST_ANNOUNCE_UNKNOWN_LIMIT) {
          stoppedEarly = true;
          console.error(`[admin] waitlist announce stopped: ${unknownSinceSent} launch emails since the last one delivered have an unknown outcome, which looks like the mail provider failing rather than one slow send. Rows ${unknownIds.join(', ')} are marked announced and may not have been mailed; check them against the provider's log before clearing any. Run again once mail is going out.`);
          break;
        }
      }
    }

    res.json({
      dry_run: false,
      batch: claimed,
      sent,
      suppressed,
      // Certainly not sent, and left for the next run.
      failed,
      // May or may not have been sent, and not retried.
      unknown,
      unknown_ids: unknownIds,
      // True when a run of unknown outcomes stopped the batch short.
      stopped_early: stoppedEarly,
      remaining: Math.max(0, summary.pending - claimed + failed),
    });
  } catch (err) {
    console.error('[admin] waitlist announce failed:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// flock_message / dm A venue card carries its name, address and category in `venue_data`
// (JSONB).
function venueCardSql(t) {
  // NULLIF collapses a card with no usable strings to NULL, and `'…' || NULL`
  // is NULL, so an empty venue_data adds no label rather than a bare prefix.
  return `('Venue card: ' || NULLIF(CONCAT_WS(' · ', ${t}.venue_data->>'name', ${t}.venue_data->>'addr', ${t}.venue_data->>'category'), ''))`;
}

const CONTENT_TEXT_SQL = {
  flock_message: (t) => `NULLIF(CONCAT_WS(chr(10), NULLIF(${t}.message_text, ''), ${venueCardSql(t)}), '')`,
  dm: (t) => `NULLIF(CONCAT_WS(chr(10), NULLIF(${t}.message_text, ''), ${venueCardSql(t)}), '')`,
  story: (t) => `NULLIF(${t}.caption, '')`,
  venue_review: (t) => `NULLIF(CONCAT_WS(chr(10), NULLIF(${t}.text, ''), ('Owner reply: ' || NULLIF(${t}.venue_reply, ''))), '')`,
  // The reply reported on its own (migration 114): the owner's words first,
  // since they are what the report is about, then the review they answer.
  venue_reply: (t) => `NULLIF(CONCAT_WS(chr(10), ('Owner reply: ' || NULLIF(${t}.venue_reply, '')), ('In answer to: ' || NULLIF(${t}.text, ''))), '')`,
  // time_slot and days are not decoration. GET /public-promotions serves all
  // FOUR of these columns to every user who opens the venue card — an earlier change's
  // own note in routes/venueDashboard.js records "Fri <slur>" being published
  // from the days field — and a wordlist screen is not a substitute for a
  // moderator being able to READ the field, because it catches slurs and not
  // "text me at 555-0100".
  venue_promotion: (t) => `NULLIF(CONCAT_WS(chr(10), NULLIF(CONCAT_WS(': ', ${t}.title, ${t}.description), ''), NULLIF(CONCAT_WS(' · ', ${t}.time_slot, ${t}.days), '')), '')`,
  // Same shape. routes/venueDashboard.js used to run rejectIfProfane on `title`
  // ALONE, leaving event_date and event_time — 40 characters of owner-typed text
  // apiece — through no screen at all; an earlier change fixed that, and both the POST and
  // the PUT now screen all three strings on the STRIPPED value. The queue still
  // reads all three, because a wordlist is not a substitute for a moderator being
  // able to READ the field: it catches slurs and not "text me at 555-0100".
  venue_event: (t) => `NULLIF(CONCAT_WS(chr(10), NULLIF(${t}.title, ''), NULLIF(CONCAT_WS(' · ', ${t}.event_date, ${t}.event_time), '')), '')`,
  // A guest has no account: the reported content IS the self-chosen name.
  guest_rsvp: (t) => `NULLIF(${t}.name, '')`,
  // The profile IS the reported content, so every field a stranger can see has to
  // reach the moderator. That is name, interests, the bio, and the avatar (served
  // by /reports/:id/image).
  //
  // bio was missing here until 2026-08-18. This comment used to say "users has no
  // bio column", which was true when it was written and stopped being true at
  // migration 026 — the column shipped, GET /users/:id/card serves it to any
  // stranger who taps the person card (routes/users.js), and 200 characters of
  // free text is exactly the surface a harassing or contact-soliciting profile
  // uses. A profile reported FOR its bio therefore arrived in the queue with the
  // offending string not displayed, and the moderator was asked to judge content
  // they could not read. Same shape as the avatar gap the paragraph above exists
  // to close, one field over.
  profile: (t) => `NULLIF(CONCAT_WS(' / ', ${t}.name, NULLIF(ARRAY_TO_STRING(${t}.interests, ', '), ''), NULLIF(${t}.bio, '')), '')`,
};

// GET /api/admin/analytics - Research analytics dashboard data
// GET /api/admin/venues/tag-url?placeId=... — the URL to program onto a
// venue's NFC tag. A query parameter, not a path parameter: every path id on
// this router is a serial settled by serialId (adminEvidence pins that), and
// a Google place id is not one. Nothing minted one before: the only code that touched
// NFC_TAG_SECRET verified, so a venue that wanted the feature the privacy
// policy describes had no path to it. Admin-only on purpose: the signature
// is static and transferable (see the header of routes/checkin.js), so a
// venue holding its own would be holding the thing that verifies its own
// reviews.
router.get('/venues/tag-url', async (req, res) => {
  try {
    const placeId = typeof req.query.placeId === 'string' ? req.query.placeId : '';
    if (!validPlaceId(placeId)) return res.status(400).json({ error: 'Invalid venue id' });
    if (!(await isKnownVenue(placeId))) return res.status(404).json({ error: 'Unknown venue' });
    const sig = nfcTagSig(placeId);
    if (!sig) return res.status(503).json({ error: 'NFC_TAG_SECRET is not set on this server, or is shorter than 32 characters, so no tag can be minted.' });
    const base = process.env.PUBLIC_WEB_URL || 'https://www.flockcorp.com';
    res.json({ url: `${base.replace(/\/$/, '')}/checkin/${encodeURIComponent(placeId)}?sig=${sig}` });
  } catch (err) {
    console.error('Tag URL error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// The fewest confirmed plans the Research tab's time to confirm is shown from.
// Under it the server sends the count and no median.
const TIME_TO_CONFIRM_MIN_PLANS = 10;

router.get('/analytics', async (req, res) => {
  try {
    const [
      totalFlocks,
      completionRate,
      avgGroupSize,
      budgetAdoption,
      timeToConfirm,
      stallPoints,
      weeklyTrends,
      userStats,
      reliabilityDistribution,
    ] = await Promise.all([
      pool.query('SELECT COUNT(*) AS count FROM flocks'),

      // A plan confirmed before migration 102 and then cancelled has no stamp, so it
      // still reads as unconfirmed.
      pool.query(
        `SELECT
        COUNT(*) FILTER (WHERE status = 'completed' OR (status = 'cancelled' AND confirmed_at IS NOT NULL)) AS confirmed,
        COUNT(*) FILTER (WHERE status IN ('completed', 'cancelled')) AS terminal
       FROM flocks`
      ),

      pool.query(
        `SELECT AVG(group_size)::NUMERIC(4,1) AS avg_size FROM research_analytics`
      ),

      pool.query(
        `SELECT
        COUNT(*) FILTER (WHERE budget_enabled = true) AS with_budget,
        COUNT(*) AS total
       FROM research_analytics`
      ),

      // Time to confirm, from flocks.confirmed_at (migration 102).
      pool.query(
        `SELECT COUNT(*)::int AS plans,
        percentile_cont(0.5) WITHIN GROUP (
          ORDER BY EXTRACT(EPOCH FROM (confirmed_at - (created_at AT TIME ZONE 'UTC'))) / 3600.0
        ) AS median_hours
       FROM flocks
       WHERE confirmed_at IS NOT NULL
         AND confirmed_at >= (created_at AT TIME ZONE 'UTC')`
      ),

      // stall_point is server-chosen today (routes/flocks.js picks one of five
      // words), so this returns five rows — but that is a property of ANOTHER
      // file, and "a route widened the set of values it writes and the thing
      // reading them back did not hear about it" is the exact drift this codebase
      // has now hit four times (003, 016, 017, and the guest_rsvp console gap).
      pool.query(
        `SELECT stall_point, COUNT(*) AS count
       FROM research_analytics
       GROUP BY stall_point
       ORDER BY count DESC
       LIMIT 50`
      ),

      pool.query(
        `SELECT
        DATE_TRUNC('week', created_at) AS week,
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE flock_completed = true) AS completed,
        AVG(group_size)::NUMERIC(4,1) AS avg_group_size
       FROM research_analytics
       WHERE created_at > NOW() - INTERVAL '8 weeks'
       GROUP BY week
       ORDER BY week DESC`
      ),

      // People accounts only, here and in the reliability split below: role 'user' and
      // not banned, the definition the Overview's People card uses
      // (services/moneyHub.js).
      pool.query(
        `SELECT COUNT(*) AS total_users,
        COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '7 days') AS new_this_week
       FROM users
       WHERE role = 'user' AND is_banned IS NOT TRUE`
      ),

      pool.query(
        `SELECT
        COUNT(*) FILTER (WHERE reliability_score >= 80) AS reliable,
        COUNT(*) FILTER (WHERE reliability_score >= 50 AND reliability_score < 80) AS moderate,
        -- >= 0, not > 0. A user marked no_show on their only plan scores
        -- exactly 0.00, and all four buckets excluded them: not >= 80, not
        -- >= 50, not > 0, not NULL. The four cells summed to less than the
        -- user count, and the cell published as the flakiest bucket was the
        -- one bucket that could not contain the flakiest users.
        COUNT(*) FILTER (WHERE reliability_score >= 0 AND reliability_score < 50) AS flaky,
        COUNT(*) FILTER (WHERE reliability_score IS NULL) AS unscored
       FROM users
       WHERE role = 'user' AND is_banned IS NOT TRUE`
      ),
    ]);

    const cr = completionRate.rows[0];
    const terminal = parseInt(cr.terminal) || 0;
    const ba = budgetAdoption.rows[0];
    const baTotal = parseInt(ba.total) || 0;
    const ttc = timeToConfirm.rows[0] || {};
    const confirmedPlans = parseInt(ttc.plans) || 0;
    const medianHours = Number(ttc.median_hours);

    res.json({
      totalFlocks: parseInt(totalFlocks.rows[0].count),
      // No ended plan is no share, not 0%.
      completionRate: terminal > 0 ? Math.round(((parseInt(cr.confirmed) || 0) / terminal) * 100) : null,
      endedPlans: terminal,
      avgGroupSize: avgGroupSize.rows[0].avg_size ? parseFloat(avgGroupSize.rows[0].avg_size) : 0,
      budgetAdoptionRate: baTotal > 0 ? Math.round((parseInt(ba.with_budget) / baTotal) * 100) : 0,
      // Withheld under the floor, here where the rule lives: a median of a
      // handful of plans says more about those plans than about confirming.
      timeToConfirm: {
        medianHours: confirmedPlans >= TIME_TO_CONFIRM_MIN_PLANS && Number.isFinite(medianHours)
          ? Math.round(medianHours * 10) / 10 : null,
        plans: confirmedPlans,
        minPlans: TIME_TO_CONFIRM_MIN_PLANS,
      },
      stallPointDistribution: stallPoints.rows,
      weeklyTrends: weeklyTrends.rows,
      totalUsers: parseInt(userStats.rows[0].total_users),
      newUsersThisWeek: parseInt(userStats.rows[0].new_this_week),
      reliabilityDistribution: reliabilityDistribution.rows[0],
    });
  } catch (err) {
    console.error('Admin analytics error:', err);
    res.status(500).json({ error: 'Failed to fetch analytics' });
  }
});

// Moderation queue (A6) — Apple 1.2 / Google UGC.

// GET /api/admin/reports?status=open&limit=200&offset=0 — moderation queue
//
//   1. ORDER. Unhandled work (open + under_review, the same pair the console's
//      UNHANDLED_STATUS names) sorts OLDEST-first, so the report that has
//      waited longest is row one and can never fall off any window. Handled
//      work still sorts newest-first below it — a closed report is read as
//      "what did we decide recently", not as a queue. r.id breaks created_at
//      ties so paging is deterministic.
router.get('/reports', async (req, res) => {
  try {
    const { status } = req.query;
    const limit = pageParam(req.query.limit, { dflt: QUEUE_LIMIT_DEFAULT, min: 1, max: QUEUE_LIMIT_MAX });
    if (limit === null) {
      return res.status(400).json({ error: `limit must be a whole number from 1 to ${QUEUE_LIMIT_MAX}` });
    }
    const offset = pageParam(req.query.offset, { dflt: 0, min: 0, max: QUEUE_OFFSET_MAX });
    if (offset === null) {
      return res.status(400).json({ error: `offset must be a whole number from 0 to ${QUEUE_OFFSET_MAX}` });
    }
    const params = [];
    let where = '';
    if (status && ['open', 'under_review', 'resolved', 'dismissed'].includes(status)) {
      params.push(status);
      where = 'WHERE r.status = $1';
    }
    // the queue returned the report row and two names, never the
    // content being reported, so moderators were asked to hide or ban with no
    // evidence in front of them. The lateral pulls the ONE reported item per
    // report (nothing else from the thread) and the excerpt is capped so a
    // 200-row queue stays a small response. Additive columns only — the
    // existing dashboard keeps rendering unchanged.
    const result = await pool.query(
      `SELECT r.*, ru.name AS reporter_name,
              tu.name AS reported_user_name, tu.is_banned AS reported_user_banned,
              -- Whether a warning could reach them at all. The warn route refuses
              -- an account with no mailable address, which every Apple Sign In
              -- user who hid their address has, so the console was offering a
              -- button that could only produce a refusal.
              (tu.email IS NOT NULL AND tu.email !~* '\.(invalid|test|example|localhost)$') AS reported_user_mailable,
              LEFT(c.body, 280) AS content_excerpt,
              (COALESCE(LENGTH(c.body), 0) > 280) AS content_excerpt_clipped,
              (c.image_url IS NOT NULL) AS content_has_image,
              -- Hosted URLs are small enough to inline in a 200-row queue.
              -- Inline base64 is not: a story photo is up to 700KB on its own
              -- (routes/stories.js caps it there) and 200 of those is a
              -- response no console should ask for.
              --
              -- An earlier change answered that by nulling the column, which made the
              -- queue unable to show the single most reported thing in a photo
              -- app: a moderator opening an image report saw an empty body and
              -- no picture, and was asked to hide or ban on the strength of the
              -- reporter's word. content_image_deferred says "there IS an
              -- image and it is not in this payload"; GET /reports/:id/image
              -- fetches it, one report at a time, at the moment somebody
              -- actually looks. Size is bounded by what the console opens
              -- rather than by the length of the queue.
              --
              -- A thumbnail would be better on the wire and is not available:
              -- there is no image library in backend/package.json, so resizing
              -- would mean a native dependency on the deploy path for a queue
              -- one person reads.
              CASE WHEN c.image_url LIKE 'data:%' OR LENGTH(c.image_url) > 500
                   THEN NULL ELSE c.image_url END AS content_image_url,
              (c.image_url IS NOT NULL
                 AND (c.image_url LIKE 'data:%' OR LENGTH(c.image_url) > 500)) AS content_image_deferred,
              c.author_id AS content_author_id,
              c.created_at AS content_created_at,
              c.is_hidden AS content_is_hidden,
              -- A guest answer retired because its person joined the plan
              -- (migration 098, utils/guestRsvp.js) is hidden and no moderator
              -- hid it. Read from is_hidden alone the console drew it as taken
              -- down and offered Restore, which un-retires it and counts the
              -- person twice, and never Hide, which the takedown below supports
              -- on a retired row (alsoDue). True only for that row.
              COALESCE(c.retired, false) AS content_retired,
              (r.content_id IS NOT NULL AND r.content_type <> 'profile' AND c.author_id IS NULL
                 AND c.body IS NULL AND c.created_at IS NULL) AS content_missing,
              -- The plan it was posted in was deleted and what the card shows is
              -- the copy kept for this report (migration 110). Nobody else can
              -- see it any more, so there is nothing left to take down.
              COALESCE(c.preserved, false) AS content_preserved,
              -- THE THREE THINGS A MODERATOR HAD TO LEAVE THE SCREEN
              -- TO FIND OUT, and could not find out at all without a psql
              -- prompt. Each is one indexed lookup per row.
              --
              -- content_open_reports  how many people are waiting on THIS piece
              --   of content. Ten reporters on one message is ten rows in this
              --   queue (the duplicate check in routes/moderation.js is
              --   per-REPORTER, deliberately, so a second person reporting the
              --   same thing is never silently swallowed). The card can now say
              --   so instead of presenting the tenth report as one more
              --   unrelated complaint. Uses idx_content_reports_content
              --   (migration 018).
              -- user_total_reports    what this account's record looks like.
              --   "First complaint anyone has made" and "eleventh this week"
              --   are different decisions and the screen showed neither.
              --   Counts every status, because a dismissed report against
              --   somebody is still a report against them.
              -- prior.action/at       what we did LAST time. A warning already
              --   given, or a takedown already made, is the difference between
              --   escalating and starting over.
              --
              -- All three are NULL-guarded on the id they key off, so a profile
              -- report (no content_id) never groups with every other profile
              -- report, and a guest RSVP report (no account behind it) reads
              -- zero rather than counting every report that names nobody.
              (SELECT COUNT(*)::int FROM content_reports dup
                 WHERE r.content_id IS NOT NULL
                   AND dup.content_type = r.content_type
                   AND dup.content_id = r.content_id
                   AND dup.status IN ('open', 'under_review')) AS content_open_reports,
              -- EARLIER, which is what the card calls it. Without the time
              -- predicate this counted reports filed AFTER this one, so an old
              -- card in a growing queue asserted a history that was partly
              -- future, and escalation decisions are about prior conduct.
              (SELECT COUNT(*)::int FROM content_reports pr
                 WHERE r.reported_user_id IS NOT NULL
                   AND pr.reported_user_id = r.reported_user_id
                   AND pr.id <> r.id
                   AND pr.created_at < r.created_at) AS user_total_reports,
              prior.action AS user_last_action,
              prior.created_at AS user_last_action_at,
              -- Who closed it, by name. content_reports.handled_by has always
              -- been written and never once shown: a second moderator opening a
              -- resolved report saw the word "resolved" and no idea whether a
              -- colleague had handled it a minute ago or a month ago. Two people
              -- acting on the same report is not prevented anywhere (every
              -- action is accepted at any status, on purpose. See the note on
              -- the console's gating), so the defence is that the screen says
              -- who already acted.
              hb.name AS handled_by_name,
              -- IS A MINOR INVOLVED. The date of birth itself never leaves this
              -- function: both columns are reduced to a boolean below and
              -- deleted from the row, so the console is told "under 18" and
              -- never told a birthday. That is the least the screen can be
              -- given and still answer the question, and the question decides
              -- whether MODERATION-LEGAL.md applies.
              --
              -- BOTH sides, because either can be the child. The reported
              -- account is the obvious one; the reporter is the one who matters
              -- when a 13-year-old is the person being sent the content.
              tu.date_of_birth AS reported_user_dob,
              ru.date_of_birth AS reporter_dob
       FROM content_reports r
       LEFT JOIN users ru ON ru.id = r.reporter_id
       LEFT JOIN users tu ON tu.id = r.reported_user_id
       LEFT JOIN users hb ON hb.id = r.handled_by
       LEFT JOIN LATERAL (
         -- The last DECISION about this account, not the last access record.
         -- 'evidence_viewed' rows are records of a moderator reading, and one
         -- of them answering "what happened last time" would be a lie.
         SELECT ma.action, ma.created_at
         FROM moderation_actions ma
         WHERE r.reported_user_id IS NOT NULL
           AND ma.target_user_id = r.reported_user_id
           AND ma.action <> 'evidence_viewed'
           AND ma.report_id IS DISTINCT FROM r.id
         ORDER BY ma.created_at DESC, ma.id DESC
         LIMIT 1
       ) prior ON true
       LEFT JOIN LATERAL (
         -- Every body expression comes from CONTENT_TEXT_SQL above, which the
         -- detail endpoint reads too, so the excerpt and the full text can never
         -- describe the same row differently.
         SELECT ${CONTENT_TEXT_SQL.flock_message('m')} AS body, m.image_url, m.sender_id AS author_id,
                m.created_at, COALESCE(m.is_hidden, false) AS is_hidden, false AS preserved, false AS retired
         FROM messages m WHERE r.content_type = 'flock_message' AND m.id = r.content_id
         UNION ALL
         SELECT ${CONTENT_TEXT_SQL.dm('d')}, d.image_url, d.sender_id, d.created_at, COALESCE(d.is_hidden, false), false, false
         FROM direct_messages d WHERE r.content_type = 'dm' AND d.id = r.content_id
         UNION ALL
         SELECT ${CONTENT_TEXT_SQL.story('s')}, s.image_url, s.user_id, s.created_at, COALESCE(s.is_hidden, false), false, false
         FROM stories s WHERE r.content_type = 'story' AND s.id = r.content_id
         UNION ALL
         SELECT ${CONTENT_TEXT_SQL.venue_review('vr')}, NULL, vr.user_id, vr.created_at, COALESCE(vr.is_hidden, false), false, false
         FROM venue_reviews vr WHERE r.content_type = 'venue_review' AND vr.id = r.content_id
         UNION ALL
         -- A reply's author is venue_reply_user_id. Its hidden state is its
         -- own flag only: Hide and Restore on this report write that flag, so
         -- a reply under a review taken down on another report still offers
         -- Hide, which is what keeps it down when the review is restored.
         SELECT ${CONTENT_TEXT_SQL.venue_reply('vy')}, NULL, vy.venue_reply_user_id, vy.created_at,
                vy.venue_reply_hidden, false, false
         FROM venue_reviews vy WHERE r.content_type = 'venue_reply' AND vy.id = r.content_id
           -- The reply the report was filed about: once a different author
           -- has answered the review (the venue changed hands), the reported
           -- words are gone and the card says so.
           AND vy.venue_reply_user_id IS NOT DISTINCT FROM r.reported_user_id
         UNION ALL
         -- Guest RSVPs have no Flock account behind them, so author_id is NULL;
         -- the reported content IS the guest's self-chosen display name.
         SELECT ${CONTENT_TEXT_SQL.guest_rsvp('gr')}, NULL, NULL, gr.created_at, COALESCE(gr.is_hidden, false), false,
                (gr.retired_at IS NOT NULL)
         FROM guest_rsvps gr WHERE r.content_type = 'guest_rsvp' AND gr.id = r.content_id
         UNION ALL
         SELECT ${CONTENT_TEXT_SQL.venue_promotion('vp')}, NULL, vp.venue_user_id,
                vp.created_at, COALESCE(vp.is_hidden, false), false, false
         FROM venue_promotions vp WHERE r.content_type = 'venue_promotion' AND vp.id = r.content_id
         UNION ALL
         -- venue_event: owner-typed copy, takedown flag added by migration 019.
         -- Listed here for the same reason it is in TAKEDOWN_TARGETS below: a
         -- type the queue cannot render is a type a moderator cannot judge, and
         -- the report already reaches this table.
         SELECT ${CONTENT_TEXT_SQL.venue_event('ve')}, NULL, ve.venue_user_id, ve.created_at, COALESCE(ve.is_hidden, false), false, false
         FROM venue_events ve WHERE r.content_type = 'venue_event' AND ve.id = r.content_id
         UNION ALL
         -- The copy a plan delete kept of a reported message or guest answer
         -- (migration 110, utils/reportEvidence.js), read only when the
         -- original is gone. The copy carries the original's own column names,
         -- so the same CONTENT_TEXT_SQL expression renders it.
         SELECT ${CONTENT_TEXT_SQL.flock_message('em')}, em.image_url, em.author_id, em.created_at, em.is_hidden, true, false
         FROM content_report_evidence em
         WHERE r.content_type = 'flock_message' AND em.content_type = 'flock_message'
           AND em.content_id = r.content_id
           AND NOT EXISTS (SELECT 1 FROM messages lm WHERE lm.id = r.content_id)
         UNION ALL
         SELECT ${CONTENT_TEXT_SQL.guest_rsvp('eg')}, NULL, NULL, eg.created_at, eg.is_hidden, true, false
         FROM content_report_evidence eg
         WHERE r.content_type = 'guest_rsvp' AND eg.content_type = 'guest_rsvp'
           AND eg.content_id = r.content_id
           AND NOT EXISTS (SELECT 1 FROM guest_rsvps lg WHERE lg.id = r.content_id)
         UNION ALL
         -- A profile report has no row to hide, which is why it is absent from
         -- TAKEDOWN_TARGETS. It is NOT absent from the queue: the profile IS
         -- the reported content. Until now the card showed the account's name
         -- and nothing else, so "sexual content" filed against an avatar
         -- reached a moderator with the avatar missing and the only available
         -- action being a permanent ban. The keyed column is reported_user_id,
         -- not content_id — a profile report carries no content_id at all.
         SELECT ${CONTENT_TEXT_SQL.profile('pu')},
                pu.profile_image_url, pu.id, pu.created_at::timestamptz, false, false, false
         FROM users pu WHERE r.content_type = 'profile' AND pu.id = r.reported_user_id
         LIMIT 1
       ) c ON true
       ${where}
       -- Unhandled work oldest-first: the report that has waited longest can
       -- never fall off a window again. The CASE is NULL for handled rows, so
       -- they tie on it and fall through to newest-first, below all open work.
       ORDER BY (r.status IN ('open', 'under_review')) DESC,
                CASE WHEN r.status IN ('open', 'under_review') THEN r.created_at END ASC,
                r.created_at DESC,
                r.id ASC
       LIMIT ${limit + 1} OFFSET ${offset}`,
      params
    );
    // One row past the limit was fetched so hasMore is a fact, not a guess.
    const reports = result.rows;
    const hasMore = reports.length > limit;
    if (hasMore) reports.length = limit;
    // WHICH ROWS CARRY A REPORTING DUTY, decided by the same function that
    // decides which alert email says CHILD SAFETY in its subject line. Derived
    // here rather than in the console for the reason every other map on this
    // router is: a second copy of the rule in a different build is a copy that
    // drifts, and this one drifting means a report with a statutory clock on it
    // renders as an ordinary row.
    for (const row of reports) {
      row.child_safety = isChildSafetyReason(row.reason);
      // The floor is 13 and the target audience is 15 to 22, so most of the queue is
      // minors and a flag on every row would say nothing.
      const reportedAge = ageFromDob(row.reported_user_dob);
      const reporterAge = ageFromDob(row.reporter_dob);
      row.reported_user_is_minor = reportedAge === null ? null : reportedAge < 18;
      row.reporter_is_minor = reporterAge === null ? null : reporterAge < 18;
      // A date of birth is not evidence and the screen never needs one.
      delete row.reported_user_dob;
      delete row.reporter_dob;
    }
    // Counts for the queue header
    const counts = await pool.query(
      `SELECT status, COUNT(*)::int AS count FROM content_reports GROUP BY status`
    );
    res.json({ reports, counts: counts.rows, limit, offset, hasMore });
  } catch (err) {
    console.error('Admin list reports error:', err);
    res.status(500).json({ error: 'Failed to fetch reports' });
  }
});

// GET /api/admin/reports/:id/image — the picture the queue could not carry
const REPORT_IMAGE_SOURCES = {
  flock_message: { table: 'messages', column: 'image_url' },
  dm: { table: 'direct_messages', column: 'image_url' },
  story: { table: 'stories', column: 'image_url' },
  // A profile report carries no content_id; the reported content is the
  // account, and the part of it that gets reported is the avatar.
  profile: { table: 'users', column: 'profile_image_url', keyedOn: 'reported_user_id' },
};

const NO_IMAGE = 'That report has no image attached.';

// Where both evidence readers look once the live row is gone: the copy a plan
// delete keeps of a reported message or guest answer (migration 110,
// utils/reportEvidence.js). It carries the original's own column names, so the
// caller's select list, aliased `t`, reads it unchanged. Any other type has no
// copy and answers as not found.
async function readPreservedCopy(report, rowId, selectList) {
  if (!PRESERVED_CONTENT_TYPES.includes(report.content_type)) return { rows: [] };
  return pool.query(
    `${selectList} FROM content_report_evidence t WHERE t.content_id = $1 AND t.content_type = $2`,
    [rowId, report.content_type]
  );
}

router.get('/reports/:id/image', async (req, res) => {
  try {
    // Same id rule as PUT /reports/:id: a non-numeric id names no row, and a 500 here
    // reads as "the console is broken" on the one screen a moderator needs to trust.
    const reportId = serialId(req.params.id);
    if (reportId === null) return res.status(404).json({ error: 'Report not found' });

    const rep = await pool.query(
      'SELECT id, content_type, content_id, reported_user_id FROM content_reports WHERE id = $1',
      [reportId]
    );
    if (rep.rows.length === 0) return res.status(404).json({ error: 'Report not found' });
    const report = rep.rows[0];

    const source = Object.prototype.hasOwnProperty.call(REPORT_IMAGE_SOURCES, report.content_type)
      ? REPORT_IMAGE_SOURCES[report.content_type]
      : null;
    if (!source) return res.status(404).json({ error: NO_IMAGE });

    const rowId = source.keyedOn === 'reported_user_id' ? report.reported_user_id : report.content_id;
    if (!rowId) return res.status(404).json({ error: NO_IMAGE });

    let found = await pool.query(
      `SELECT ${source.column} AS image_url FROM ${source.table} WHERE id = $1`,
      [rowId]
    );
    if (found.rows.length === 0) found = await readPreservedCopy(report, rowId, 'SELECT t.image_url');
    if (found.rows.length === 0) {
      return res.status(404).json({ error: 'That content no longer exists. Dismiss the report instead.' });
    }
    const imageUrl = found.rows[0].image_url;
    if (!imageUrl) return res.status(404).json({ error: NO_IMAGE });

    // Until now nothing distinguished a moderator who opened one report from one who
    // enumerated the queue.
    await pool.query(
      `INSERT INTO moderation_actions (report_id, moderator_id, action, content_type, content_id, reason)
       VALUES ($1, $2, 'evidence_viewed', $3, $4, 'image')`,
      [reportId, req.user.id, report.content_type, report.content_id]
    );

    // Reported UGC, served to a moderator, sometimes from a minor's camera
    // roll. It must not sit in a proxy or a browser cache.
    res.set('Cache-Control', 'no-store, private');
    res.json({
      reportId,
      contentType: report.content_type,
      contentId: report.content_id,
      imageUrl,
    });
  } catch (err) {
    console.error('Admin report image error:', err);
    res.status(500).json({ error: 'Failed to load the reported image' });
  }
});

// GET /api/admin/reports/:id/content — the rest of the words
const REPORT_TEXT_SOURCES = {
  flock_message: { table: 'messages' },
  dm: { table: 'direct_messages' },
  story: { table: 'stories' },
  venue_review: { table: 'venue_reviews' },
  // sameAuthor: read only while the reply's author is still the one the
  // report named, the same binding the queue and the takedown use.
  venue_reply: { table: 'venue_reviews', sameAuthor: 'venue_reply_user_id' },
  venue_promotion: { table: 'venue_promotions' },
  venue_event: { table: 'venue_events' },
  guest_rsvp: { table: 'guest_rsvps' },
  // A profile report carries no content_id; the row IS the account.
  profile: { table: 'users', keyedOn: 'reported_user_id' },
};

// One row, one admin, one open card — but still bounded.
const FULL_TEXT_MAX = 20000;
const NO_TEXT = 'That report has no text content.';

router.get('/reports/:id/content', async (req, res) => {
  try {
    const reportId = serialId(req.params.id);
    if (reportId === null) return res.status(404).json({ error: 'Report not found' });

    const rep = await pool.query(
      'SELECT id, content_type, content_id, reported_user_id FROM content_reports WHERE id = $1',
      [reportId]
    );
    if (rep.rows.length === 0) return res.status(404).json({ error: 'Report not found' });
    const report = rep.rows[0];

    const own = (map, key) => (Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null);
    const source = own(REPORT_TEXT_SOURCES, report.content_type);
    const bodySql = own(CONTENT_TEXT_SQL, report.content_type);
    if (!source || typeof bodySql !== 'function') return res.status(404).json({ error: NO_TEXT });

    const rowId = source.keyedOn === 'reported_user_id' ? report.reported_user_id : report.content_id;
    if (!rowId) return res.status(404).json({ error: NO_TEXT });

    const textOf = `SELECT LEFT(${bodySql('t')}, ${FULL_TEXT_MAX}) AS body,
              (COALESCE(LENGTH(${bodySql('t')}), 0) > ${FULL_TEXT_MAX}) AS clipped,
              COALESCE(LENGTH(${bodySql('t')}), 0) AS total_length`;
    const authorBound = source.sameAuthor ? ` AND t.${source.sameAuthor} IS NOT DISTINCT FROM $2::int` : '';
    let found = await pool.query(
      `${textOf} FROM ${source.table} t WHERE t.id = $1${authorBound}`,
      source.sameAuthor ? [rowId, report.reported_user_id] : [rowId]
    );
    if (found.rows.length === 0) found = await readPreservedCopy(report, rowId, textOf);
    if (found.rows.length === 0) {
      // Distinct from "no text": the row is gone, which is also the answer to
      // why the card looked empty, and it names the action still available.
      return res.status(404).json({ error: 'That content no longer exists. Dismiss the report instead.' });
    }
    const { body, clipped, total_length: totalLength } = found.rows[0];
    if (!body) return res.status(404).json({ error: NO_TEXT });

    await pool.query(
      `INSERT INTO moderation_actions (report_id, moderator_id, action, content_type, content_id, reason)
       VALUES ($1, $2, 'evidence_viewed', $3, $4, 'full text')`,
      [reportId, req.user.id, report.content_type, report.content_id]
    );

    // Reported UGC, sometimes written by a minor, served to a moderator. It must
    // not sit in a proxy or a browser cache — same rule as the image endpoint.
    res.set('Cache-Control', 'no-store, private');
    res.json({
      reportId,
      contentType: report.content_type,
      contentId: report.content_id,
      text: body,
      clipped: !!clipped,
      totalLength: Number(totalLength) || 0,
    });
  } catch (err) {
    console.error('Admin report content error:', err);
    res.status(500).json({ error: 'Failed to load the reported text' });
  }
});

// ROUND 22 — WHO IS TOLD, RE-DECIDED PER TYPE.
//
//   2. venue_promotion drops from `venueDetailPromos` for a viewer (App.js's
//      venue_content effect calls dropContentById there) and stays
//      marked-not-dropped on the owner's own list, which
//      routes/venueDashboard.js keeps visible on purpose so the owner is told
//      rather than mystified.
//
// THE ROOM. The venue-viewer room did not exist and reusing the crowd room was
// not an option, which is why an earlier change stopped here. `venue:{placeId}` is
// joined off `activeVenue` (the map bottom sheet) and off the venue OWNER's own
// dashboard; the review and promotion state is keyed on `venueDetailModal`,
// which is also opened from a flock card, a search result and a chat share. The
// crowd room is therefore wrong in both directions at once: it misses every
// card that was opened without a map pin, and it delivers to map-sheet viewers
// who hold none of this state and to the owner dashboard, which App.js
// deliberately does NOT retract from (its review header stats come from the
// server, so dropping a row there prints "12 reviews" over eleven).
// `venue_content:{placeId}` in sockets/handlers.js is joined and left with the
// card that holds the content, which is exactly the lifetime of the state being
// retracted. See emitToVenueContentViewers there for the room's own rules.
//
//     takedowns happen at the rate a moderator clicks a button, not at traffic
//     rate, the predicate is two indexed EXISTS clauses, and it is bounded by
//     the author's own friend and flock-mate count. The real reason is that
//     there is nobody to tell: the launch client renders no stories at all
//     (`getStories` in frontend/src/services/api.js has zero callers and App.js
//     does not contain the word), which is why App.js's TAKEDOWN_HANDLED marks
//     story 'none' and frontend/src/__tests__/contentTakedownWiring.test.js
//     pins that claim to the absence of the reader. An earlier change named story as the
//     type to widen FIRST; on current facts it is the one to widen LAST, and
//     the commit that ships a story feed is the one that owes it.
const TAKEDOWN_TARGETS = {
  // Flock chat: the audience is the flock, not the author.
  flock_message: { table: 'messages', audience: 'flock_id, NULL::int AS notify_a, NULL::int AS notify_b, NULL::text AS place_id' },
  // A DM has exactly two people who can see it, and both need to be told: the
  // recipient so it leaves their thread, the author so a takedown is not silent.
  dm: { table: 'direct_messages', audience: 'NULL::int AS flock_id, sender_id AS notify_a, receiver_id AS notify_b, NULL::text AS place_id' },
  story: { table: 'stories', audience: 'NULL::int AS flock_id, user_id AS notify_a, NULL::int AS notify_b, NULL::text AS place_id' },
  // The two public venue types. `google_place_id` is what addresses the room,
  // and it is read out of the row being hidden rather than off the report, so
  // it names the venue the content is actually attached to.
  venue_review: { table: 'venue_reviews', audience: 'NULL::int AS flock_id, user_id AS notify_a, NULL::int AS notify_b, google_place_id AS place_id' },
  // `sameAuthor` binds the takedown to the reply the report named: a reply a
  // later owner wrote over it is somebody else's words, and reads as gone.
  venue_reply: { table: 'venue_reviews', audience: 'NULL::int AS flock_id, venue_reply_user_id AS notify_a, NULL::int AS notify_b, google_place_id AS place_id', column: 'venue_reply_hidden', sameAuthor: 'venue_reply_user_id' },
  venue_promotion: { table: 'venue_promotions', audience: 'NULL::int AS flock_id, venue_user_id AS notify_a, NULL::int AS notify_b, google_place_id AS place_id' },
  // venue_event: is_hidden added by migration 019.
  venue_event: { table: 'venue_events', audience: 'NULL::int AS flock_id, venue_user_id AS notify_a, NULL::int AS notify_b, google_place_id AS place_id' },
  // A guest RSVP has no account behind it, so there is nobody personal to tell; the flock
  // members watching the roster are the whole audience.
  guest_rsvp: { table: 'guest_rsvps', audience: 'flock_id, NULL::int AS notify_a, NULL::int AS notify_b, NULL::text AS place_id', alsoSet: 'retired_at = NULL', alsoDue: 'retired_at IS NOT NULL', notRestorable: 'retired_at IS NOT NULL' },
};

// Deliberately NOT a push notification: services/pushHelper.js is a no-op
// without FIREBASE_SERVICE_ACCOUNT and delivers nothing to a user with no
// registered device, so a "warning" that rides only on push is a warning that
// silently reaches nobody. Deliberately NOT an in-app notice either: there is
// no notifications table and no screen that would render one, and inventing one
// here would be claiming a surface that does not exist.
const WARN_SUBJECT = 'About your recent activity on Flock';

const BAN_SUBJECT = 'Your Flock account has been banned';

function banEmailText(name) {
  return [
    `Hi ${name || 'there'},`,
    '',
    'A moderator reviewed a report about your account. What they found broke our '
    + 'Community Guidelines in a way that ends your access, so your account is banned. '
    + 'A ban is permanent.',
    '',
    'You can still delete your account from the app, and SOS still works.',
    '',
    'The guidelines are at https://www.flockcorp.com/guidelines. '
    + 'If you think this was a mistake, reply to this email and a person will read it.',
    '',
    'The Flock Team',
  ].join('\n');
}

function banEmailHtml(name) {
  const safe = emailService.escapeHtml(String(name || 'there'));
  return `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:15px;line-height:1.5;color:#16233a">
    <p>Hi ${safe},</p>
    <p>A moderator reviewed a report about your account. What they found broke our Community Guidelines in a way that ends your access, so your account is banned. A ban is permanent.</p>
    <p>You can still delete your account from the app, and SOS still works.</p>
    <p>The guidelines are at <a href="https://www.flockcorp.com/guidelines">flockcorp.com/guidelines</a>. If you think this was a mistake, reply to this email and a person will read it.</p>
    <p>The Flock Team</p>
  </div>`;
}

// The reporter hears back once.
const REPORT_FOLLOWUP_SUBJECT = 'About something you reported on Flock';

function reportFollowupText(name) {
  return [
    `Hi ${name || 'there'},`,
    '',
    'A moderator reviewed what you reported and it has been handled. We do not say '
    + 'what was done or to whom, so nobody can tell who reported them.',
    '',
    'Thank you for saying something.',
    '',
    'The Flock Team',
  ].join('\n');
}

function reportFollowupHtml(name) {
  const safe = emailService.escapeHtml(String(name || 'there'));
  return `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:15px;line-height:1.5;color:#16233a">
    <p>Hi ${safe},</p>
    <p>A moderator reviewed what you reported and it has been handled. We do not say what was done or to whom, so nobody can tell who reported them.</p>
    <p>Thank you for saying something.</p>
    <p>The Flock Team</p>
  </div>`;
}

function warnEmailText(name) {
  return [
    `Hi ${name || 'there'},`,
    '',
    'Someone reported content you posted on Flock, and a moderator reviewed it. '
    + 'It broke our Community Guidelines, so this is a warning on your account.',
    '',
    'What happens next is up to you. Accounts that keep breaking the guidelines get banned, '
    + 'and a ban is permanent.',
    '',
    'The guidelines are at https://www.flockcorp.com/guidelines. '
    + 'If you think this was a mistake, reply to this email and a person will read it.',
    '',
    'The Flock Team',
  ].join('\n');
}

function warnEmailHtml(name) {
  const safe = emailService.escapeHtml(String(name || 'there'));
  return `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:15px;line-height:1.5;color:#16233a">
    <p>Hi ${safe},</p>
    <p>Someone reported content you posted on Flock, and a moderator reviewed it. It broke our Community Guidelines, so this is a warning on your account.</p>
    <p>What happens next is up to you. Accounts that keep breaking the guidelines get banned, and a ban is permanent.</p>
    <p>The guidelines are at <a href="https://www.flockcorp.com/guidelines">flockcorp.com/guidelines</a>. If you think this was a mistake, reply to this email and a person will read it.</p>
    <p>The Flock Team</p>
  </div>`;
}

// An account deletion locks every report naming the account in id order and
// only then the account row (routes/users.js, ACCOUNT_REPORT_LOCKS_SQL). A ban
// took the account row first and the report second, so a ban racing the
// reported account's own deletion could end up holding one each, and Postgres
// broke the cycle with 40P01: a 500 for one of the two, for nothing either
// could see. A takedown's sibling sweep had the same shape, holding this
// report and then reaching, in scan order, reports the deletion already held.
const MODERATION_REPORT_LOCKS_SQL = `SELECT id, reported_user_id FROM content_reports
   WHERE id = $1
      OR ($2::boolean AND content_type = $3 AND content_id = $4
          AND status IN ('open', 'under_review'))
   ORDER BY id
   FOR UPDATE`;

// PUT /api/admin/reports/:id — take a moderation action:
//   action ∈ 'hide' (take content down) | 'unhide' (put it back) | 'warn' |
//            'ban' | 'unban' | 'dismiss'
router.put('/reports/:id', async (req, res) => {
  try {
    const reportId = serialId(req.params.id);
    if (reportId === null) return res.status(404).json({ error: 'Report not found' });

    // Do not read it as a tested guard.
    const { action, reason } = req.body || {};
    if (!['hide', 'unhide', 'warn', 'ban', 'unban', 'dismiss'].includes(action)) {
      return res.status(400).json({ error: 'Invalid action' });
    }
    if (reason !== undefined && reason !== null) {
      if (typeof reason !== 'string') {
        return res.status(400).json({ error: 'reason must be text' });
      }
      if (reason.length > 1000) {
        return res.status(400).json({ error: 'reason is too long (max 1000 characters)' });
      }
    }

    const rep = await pool.query('SELECT * FROM content_reports WHERE id = $1', [reportId]);
    if (rep.rows.length === 0) return res.status(404).json({ error: 'Report not found' });
    const report = rep.rows[0];

    // An un-hide resolves the report as DISMISSED, not resolved.
    const newStatus = (action === 'dismiss' || action === 'unhide' || action === 'unban') ? 'dismissed' : 'resolved';

    if (action === 'warn') {
      if (!report.reported_user_id) {
        return res.status(400).json({ error: 'This report names no user, so there is nobody to warn. Hide the content or dismiss the report.' });
      }
      const who = await pool.query(
        'SELECT id, name, email, is_banned FROM users WHERE id = $1',
        [report.reported_user_id]
      );
      const target = who.rows[0];
      if (!target) {
        return res.status(404).json({ error: 'That user no longer exists. Dismiss the report instead.' });
      }
      if (target.is_banned) {
        return res.status(409).json({ error: 'That account is already banned, so a warning would say less than what has already happened. Unban it first if that is what you mean to do.' });
      }
      if (!emailService.isMailableAddress(target.email)) {
        // An Apple private-relay placeholder or an evicted-squat tombstone.
        return res.status(409).json({ error: 'That account has no address a warning could be sent to, so the only real options are a takedown, a ban, or dismissing the report.' });
      }
      const sent = await emailService.sendEmail({
        to: target.email,
        subject: WARN_SUBJECT,
        text: warnEmailText(target.name),
        html: warnEmailHtml(target.name),
      });
      if (!sent || !sent.sent) {
        console.error(`[MODERATION] warning email for report ${reportId} was NOT delivered (${sent && (sent.error || sent.reason) ? (sent.error || sent.reason) : 'skipped'}); nothing was recorded.`);
        return res.status(502).json({ error: 'The warning email could not be sent, so nothing was recorded. Try again, or ban the account if this cannot wait.' });
      }
    }

    // the mutation, the report resolution and the audit row were
    // three independent pool.query calls. A failure between them could ban a
    // user or hide content with NO audit record, or resolve a report that was
    // never acted on. All three commit together or none of them do.
    const client = await pool.connect();
    let actionType;
    let banTargetId = null;
    let refusal = null;
    let audience = null;
    // How many OTHER open reports about the same content this takedown closed.
    let sweptReporterIds = [];
    let alsoResolved = 0;
    let sweepSiblingReports = false;
    try {
      await client.query('BEGIN');
      // Before any other row; see MODERATION_REPORT_LOCKS_SQL.
      const locked = await client.query(MODERATION_REPORT_LOCKS_SQL,
        [reportId, action === 'hide', report.content_type, report.content_id || null]);
      const lockedReport = (locked.rows || []).find((r) => Number(r.id) === Number(reportId));
      // Who the audit row names: the report as it stands under the lock.
      const auditTargetId = lockedReport ? lockedReport.reported_user_id : report.reported_user_id;

      if (action === 'hide' || action === 'unhide') {
        const hiding = action === 'hide';
        // hasOwnProperty for the same reason the image route uses it: a bare
        // lookup answers 'constructor' and '__proto__' from the prototype chain
        // with a truthy object, and `UPDATE undefined SET is_hidden` is a 500
        // the moderator reads as "the takedown failed" instead of the honest
        // refusal below. The content_reports CHECK makes it unreachable today.
        const target = Object.prototype.hasOwnProperty.call(TAKEDOWN_TARGETS, report.content_type)
          ? TAKEDOWN_TARGETS[report.content_type]
          : null;

        // FAIL LOUDLY. A 'profile' report has no row in this map, so
        // the UPDATE never ran — and the route still answered "Action applied",
        // resolved the report, and wrote an audit row claiming content_hidden.
        if (!target || !report.content_id) {
          refusal = {
            status: 400,
            error: report.content_type === 'profile'
              // "or dismiss the report" on both halves because it is the one
              // alternative that is always available: an un-hide can be reached
              // on a report whose user was never banned, so offering only
              // "unban" would name an action that does nothing.
              ? `A profile report has no content to ${hiding ? 'hide' : 'restore'}. ${hiding ? 'Ban' : 'Unban'} the user or dismiss the report.`
              : `There is nothing to ${hiding ? 'hide' : 'restore'} on this report.`,
          };
        } else {
          // RETURNING captures the audience INSIDE the transaction.
          const changed = await client.query(
            `UPDATE ${target.table} SET ${target.column || 'is_hidden'} = $1${target.alsoSet ? `, ${target.alsoSet}` : ''} WHERE id = $2 AND (COALESCE(${target.column || 'is_hidden'}, false) IS DISTINCT FROM $1${target.alsoDue ? ` OR ${target.alsoDue}` : ''})${!hiding && target.notRestorable ? ` AND NOT (${target.notRestorable})` : ''}${target.sameAuthor ? ` AND ${target.sameAuthor} IS NOT DISTINCT FROM $3::int` : ''} RETURNING ${target.audience}`,
            target.sameAuthor ? [hiding, report.content_id, report.reported_user_id] : [hiding, report.content_id]
          );
          // Why nothing changed, when nothing did: gone, already in that state,
          // or (an un-hide only) a row that may not be restored.
          const unrestorableAsked = !hiding && Boolean(target.notRestorable);
          const stillRow = changed.rowCount === 0
            ? (await client.query(
              `SELECT ${unrestorableAsked ? `(${target.notRestorable}) AS not_restorable` : '1'} FROM ${target.table} WHERE id = $1${target.sameAuthor ? ` AND ${target.sameAuthor} IS NOT DISTINCT FROM $2::int` : ''}`,
              target.sameAuthor ? [report.content_id, report.reported_user_id] : [report.content_id]
            )).rows[0] || null
            : null;
          const stillThere = Boolean(stillRow);
          if (changed.rowCount === 0 && stillThere) {
            refusal = hiding
              ? { status: 409, error: 'That content is already hidden. Dismiss the report instead.' }
              : unrestorableAsked && stillRow.not_restorable === true
                ? { status: 409, error: 'That guest answer was put away when its person joined the plan, so restoring it would count them twice. Dismiss the report instead.' }
                : { status: 409, error: 'That content is not hidden, so there is nothing to restore. Dismiss the report instead.' };
          } else if (changed.rowCount === 0) {
            refusal = hiding
              ? { status: 404, error: 'That content no longer exists. Dismiss the report instead.' }
              // Every refusal on this route leaves the moderator an action they can
              // actually take.
              : { status: 404, error: 'That content no longer exists, so there is nothing to restore. Dismiss the report instead.' };
          } else {
            actionType = hiding ? 'content_hidden' : 'content_restored';
            // routes/moderation.js dedupes per REPORTER and nothing else, on
            // purpose: a second person reporting the same thing is a second
            // person waiting on an answer and must never be swallowed. The
            // consequence lands here. Once the content is hidden, every other
            // open report about it describes something that is already gone.
            //
            // Hiding closes them, in the SAME transaction as the takedown, so
            // there is no window in which the content is down and the reports
            // still say open. Each closed row records handled_by and
            // resolved_at like any other, which is the audit trail for those
            // rows; the single content_hidden action row names this exact
            // content_type and content_id, so "why did report #N close" is
            // answered by the takedown of the thing it was about. One audit row
            // per swept report would put two hundred rows into a LIMIT 200 log
            // and bury the decision that caused them.
            sweepSiblingReports = hiding;
            const row = changed.rows[0];
            audience = {
              flockId: row.flock_id ?? null,
              // Nullable on purpose: messages.sender_id is ON DELETE SET NULL,
              // and a guest RSVP has no account behind it at all.
              userIds: [row.notify_a, row.notify_b].filter((id) => id != null),
              // `typeof` rather than `?? null` is BELT AND BRACES, and worth
              // saying so rather than letting it read as a tested guard: every
              // non-string google_place_id is refused a second time by
              // emitToVenueContentViewers, so swapping this for `?? null`
              // changes no behaviour (MEASURED — the mutation passes every test
              // in __tests__/takedownAudience.test.js). It earns its place by
              // making `audience.placeId` honestly `string | null` for anything
              // that reads this object later, rather than "whatever the column
              // held", which is how the value would reach a room name if a
              // future caller trusted it without the helper.
              placeId: typeof row.place_id === 'string' ? row.place_id : null,
            };
          }
        }
      } else if (action === 'ban' || action === 'unban') {
        // Same lie, same fix: without a reported user there is nobody to ban.
        if (!report.reported_user_id) {
          refusal = { status: 400, error: 'This report names no user, so there is nobody to ban or unban.' };
        } else {
          const banned = action === 'ban';
          // Un-ban is deliberately NOT guarded: it is the recovery direction and it
          // cannot lock anybody out.
          const changed = await client.query(
            banned
              ? `UPDATE users SET is_banned = true, banned_at = NOW()
                 WHERE id = $1 AND COALESCE(role, 'user') <> 'admin' AND is_banned IS NOT TRUE`
              : 'UPDATE users SET is_banned = false, banned_at = NULL WHERE id = $1 AND is_banned IS TRUE',
            [report.reported_user_id]
          );
          if (changed.rowCount === 0 && banned) {
            const who = await client.query('SELECT id, role, is_banned FROM users WHERE id = $1', [report.reported_user_id]);
            refusal = who.rows.length === 0
              ? { status: 404, error: 'That user no longer exists. Dismiss the report instead.' }
              : who.rows[0].is_banned
              ? { status: 409, error: 'That account is already banned. Dismiss the report instead.' }
              : {
                status: 403,
                error: report.reported_user_id === req.user.id
                  ? 'You cannot ban your own moderator account. A banned account cannot reach this console, and nothing in the app can undo that.'
                  : 'That account is a moderator, and a banned moderator cannot reach this console again. Remove its admin role on the deployment first.',
              };
          } else if (changed.rowCount === 0) {
            const who = await client.query('SELECT id, is_banned FROM users WHERE id = $1', [report.reported_user_id]);
            refusal = who.rows.length === 0
              ? { status: 404, error: 'That user no longer exists. Dismiss the report instead.' }
              : { status: 409, error: 'That account is not banned. Dismiss the report instead.' };
          } else {
            actionType = banned ? 'user_banned' : 'user_unbanned';
            if (banned) banTargetId = report.reported_user_id;
          }
        }
      } else if (action === 'warn') {
        // The email is already delivered.
        actionType = 'user_warned';
      } else {
        actionType = 'dismissed';
      }

      if (refusal) {
        await client.query('ROLLBACK');
      } else {
        await client.query(
          'UPDATE content_reports SET status = $1, handled_by = $2, resolved_at = NOW() WHERE id = $3',
          [newStatus, req.user.id, reportId]
        );
        // The other people waiting on this same piece of content.
        if (sweepSiblingReports) {
          const swept = await client.query(
            `UPDATE content_reports SET status = 'resolved', handled_by = $1, resolved_at = NOW()
             WHERE content_type = $2 AND content_id = $3 AND id <> $4
               AND status IN ('open', 'under_review')
             RETURNING reporter_id`,
            [req.user.id, report.content_type, report.content_id, reportId]
          );
          alsoResolved = swept.rowCount || 0;
          // The follow-up names no outcome and no person, so it is safe to send to all of
          // them, which is the case brigading makes.
          sweptReporterIds = [...new Set((swept.rows || []).map(r => r.reporter_id).filter(Boolean))].slice(0, 200);
        }
        await client.query(
          `INSERT INTO moderation_actions (report_id, moderator_id, target_user_id, action, content_type, content_id, reason)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [reportId, req.user.id, auditTargetId || null, actionType, report.content_type, report.content_id || null, reason || null]
        );

        await client.query('COMMIT');
      }
    } catch (txErr) {
      await client.query('ROLLBACK').catch(() => {});
      throw txErr;
    } finally {
      client.release();
    }

    if (refusal) {
      return res.status(refusal.status).json({ error: refusal.error });
    }

    // Ban must bite NOW: the socket handshake checks is_banned once, so an established
    // connection would otherwise keep working indefinitely.
    if (banTargetId) {
      const io = req.app.get('io');
      if (io) io.in(`user:${banTargetId}`).disconnectSockets(true);
    }

    // Told. Both after the commit, both best-effort, neither able to change
    // the answer above. See BAN_SUBJECT and REPORT_FOLLOWUP_SUBJECT.
    if (banTargetId) {
      pool.query('SELECT name, email FROM users WHERE id = $1', [banTargetId])
        .then(async (r) => {
          const t = r.rows[0];
          // An unmailable address used to be a silent return. An Apple Sign In
          // account that hid its address holds one, which is common, so a ban
          // could send nothing, record nothing, and the console still said the
          // notice went. Say it in the log either way.
          if (!t) return console.warn(`[MODERATION] ban notice for user ${banTargetId} not sent: the account is gone`);
          if (!emailService.isMailableAddress(t.email)) {
            return console.warn(`[MODERATION] ban notice for user ${banTargetId} not sent: no mailable address on the account`);
          }
          const sent = await emailService.sendEmail({ to: t.email, subject: BAN_SUBJECT, text: banEmailText(t.name), html: banEmailHtml(t.name) });
          if (sent && sent.sent === false) {
            console.warn(`[MODERATION] ban notice for user ${banTargetId} was refused: ${sent.reason || 'unknown'}`);
          }
        })
        .catch((e) => console.error(`[MODERATION] ban notice for user ${banTargetId} not sent: ${e.message}`));
    }
    if (newStatus === 'resolved') {
      // Every reporter of this content, not only the one whose report the
      // moderator happened to open.
      const followUpIds = [reportId, ...sweptReporterIds.map(() => null)].filter(Boolean);
      pool.query(
        `SELECT u.name, u.email FROM content_reports r JOIN users u ON u.id = r.reporter_id WHERE r.id = ANY($1::int[])
         UNION
         SELECT u.name, u.email FROM users u WHERE u.id = ANY($2::int[])`,
        [followUpIds, sweptReporterIds]
      )
        .then(async (r) => {
          for (const t of r.rows) {
            if (!t || !emailService.isMailableAddress(t.email)) continue;
            const sent = await emailService.sendEmail({ to: t.email, subject: REPORT_FOLLOWUP_SUBJECT, text: reportFollowupText(t.name), html: reportFollowupHtml(t.name) });
            if (sent && sent.sent === false) {
              console.warn(`[MODERATION] reporter follow-up for report ${reportId} was refused: ${sent.reason || 'unknown'}`);
            }
          }
        })
        .catch((e) => console.error(`[MODERATION] reporter follow-up for report ${reportId} not sent: ${e.message}`));
    }

    // How far this reaches depends entirely on the TAKEDOWN_TARGETS entry, and
    // for story it reaches the author and nobody else. The table up there lists
    // which is which and why that one stays narrow; do not read the paragraph
    // above as a promise that every viewer is told.
    if (audience) {
      try {
        const io = req.app.get('io');
        if (io) {
          const event = actionType === 'content_hidden' ? 'content_removed' : 'content_restored';
          // No moderator id, no reason, no reporter: the reason is free text a
          // moderator wrote for other moderators, and the reporter's identity
          // is the one thing a report must never hand to the reported.
          const payload = {
            contentType: report.content_type,
            contentId: report.content_id,
            flockId: audience.flockId,
          };
          // Membership is re-read at emit time by emitToFlockMembers, so this cannot
          // reach someone whose membership has already ended.
          const already = new Set();
          if (audience.flockId != null) {
            for (const id of await emitToFlockMembers(io, audience.flockId, event, payload)) {
              already.add(id);
            }
          }
          for (const uid of new Set(audience.userIds)) {
            if (already.has(uid)) continue;
            io.to(`user:${uid}`).emit(event, payload);
          }
          // The venue card viewers, LAST — the author is owed the notice whatever happens
          // to the room emit, and this one is addressed to a room rather than to a list
          // of ids.
          if (audience.placeId) {
            emitToVenueContentViewers(io, audience.placeId, event, payload);
          }
        }
      } catch (emitErr) {
        // A socket failure must not turn that into a 500 that tells the moderator to try
        // the takedown again.
        console.error('Takedown notify failed (the action itself committed):', emitErr);
      }
    }

    // A TAKEDOWN RETIRES THE PIN TOO (migration 068). Every pin read drops a
    // hidden message, so its pin row stayed where nobody could see it to
    // unpin it, holding one of the flock's three seats, and the members'
    // pinned bar was never told it had changed. The row goes and the list is
    // sent again, filtered per member by routes/messages.js broadcastPins.
    if (audience && action === 'hide' && report.content_type === 'flock_message' && report.content_id) {
      try {
        const unpinned = await pool.query(
          'DELETE FROM pinned_messages WHERE message_id = $1 RETURNING flock_id',
          [report.content_id]
        );
        const pinnedIn = [...new Set(unpinned.rows.map((r) => r.flock_id))];
        if (pinnedIn.length > 0) {
          const { broadcastPins } = require('./messages');
          for (const flockId of pinnedIn) broadcastPins(req, flockId);
        }
      } catch (pinErr) {
        console.error('Takedown unpin failed (the action itself committed):', pinErr.message);
      }
    }

    res.json({ message: 'Action applied', status: newStatus, action: actionType, alsoResolved });
  } catch (err) {
    console.error('Admin moderate error:', err);
    res.status(500).json({ error: 'Failed to apply action' });
  }
});

router.get('/venues/unverified', async (req, res) => {
  try {
    const result = await pool.query(
      // Claims whose owner pressed "Request verification" come FIRST, oldest
      // request first, so the person who has waited longest cannot fall off
      // the window — the same fairness rule the report queue adopted in an earlier change, for the same reason. Un-requested claims (junk included) keep the
      // old newest-first order below them. verification_requested_at is
      // migration 047; routes/venueProfile.js POST /request-verification is
      // the only writer of a non-null value.
      `SELECT vp.id, vp.user_id, vp.business_name, vp.location, vp.google_place_id,
              vp.created_at, vp.verification_requested_at, u.email
       FROM venue_profiles vp JOIN users u ON u.id = vp.user_id
       WHERE vp.verified = false
       ORDER BY (vp.verification_requested_at IS NOT NULL) DESC,
                vp.verification_requested_at ASC,
                vp.created_at DESC
       LIMIT 200`
    );
    res.json({ venues: result.rows });
  } catch (err) {
    console.error('Admin unverified venues error:', err);
    res.status(500).json({ error: 'Failed to load venues' });
  }
});


// WHAT THE DECLINE EMAIL DOES NOT SAY: the admin's `reason`. That field lands
// in moderation_actions and is written for the next moderator, not for the
// person it is about. It can hold an internal note, and a reason for refusing a
// claim is also a description of what a second attempt would need to defeat.
const VERIFY_DECIDED_SUBJECT = (verified, name) => (verified
  ? `${name} is verified on Flock`
  : `About your verification request for ${name}`);

const { venueBillingEnabled, getVenueTier } = require('../services/venueEntitlements');
// The verify route stops a revoked claim's Roost billing through it.
const venueBilling = require('../services/venueBilling');
async function roostIsOnFor(ownerUserId) {
  if (!venueBillingEnabled()) return true;
  if (ownerUserId == null) return null;
  try {
    return (await getVenueTier(ownerUserId)) === 'pro';
  } catch (err) {
    console.error('[venue-verification] plan lookup failed, the email leaves Roost out:', err.message);
    return null;
  }
}

async function notifyVerificationDecided(row) {
  const to = row.owner_email;
  if (!to || !emailService.isMailableAddress(to)) {
    console.log(
      `[venue-verification] profile #${row.id} decided (verified=${row.verified}) `
      + 'but the owner has no mailable address on file, so nobody was told.'
    );
    return;
  }

  const esc = emailService.escapeHtml;
  const name = String(row.business_name || 'Your venue').slice(0, 200);
  const owner = String(row.owner_name || '').slice(0, 120);
  const hello = owner ? `Hi ${owner},` : 'Hi,';
  const roost = await roostIsOnFor(row.owner_user_id);

  const body = row.verified
    ? [
      `${name} is now verified.`,
      'The verified badge shows on your listing. Your promotions show on your venue card now, and you can reply to reviews and set your live number.',
      roost === true ? 'Roost, the forecast and advisor for your venue, is on too.' : null,
      roost === false ? 'Roost, the forecast and advisor for your venue, is a paid plan. Your dashboard lists what it includes.' : null,
      'If anything about the listing is wrong, reply to this email and tell us what to change.',
    ].filter(Boolean)
    : [
      `We looked at your verification request for ${name} and we have not verified it.`,
      roost === true
        ? 'Your venue page and your account are unchanged and still yours. What verification adds is the badge, your promotions on your venue card, review replies, your live number and Roost, so those stay off for now.'
        : 'Your venue page and your account are unchanged and still yours. What verification adds is the badge, your promotions on your venue card, review replies and your live number, so those stay off for now.',
      'If you run this venue and think we got this wrong, reply to this email and tell us who you are and how you are connected to it. A person reads these.',
    ];

  const result = await emailService.sendEmail({
    to,
    subject: VERIFY_DECIDED_SUBJECT(row.verified, name),
    html: `<p>${esc(hello)}</p>` + body.map((line) => `<p>${esc(line)}</p>`).join(''),
    text: `${hello}\n\n${body.join('\n\n')}`,
  });

  if (!result.sent) {
    console.error(
      `[venue-verification] profile #${row.id}: the owner was not told (verified=${row.verified}, `
      + `${result.error || result.reason || 'skipped'}). They will find out by noticing, which for a `
      + 'decline means they will probably just request it again.'
    );
  }
}

router.put('/venues/:profileId/verify', async (req, res) => {
  try {
    // venue_profiles.id is a SERIAL integer, so anything that is not all digits names no
    // row.
    const profileId = serialId(req.params.profileId);
    if (profileId === null) return res.status(404).json({ error: 'Venue profile not found' });
    const payload = req.body || {};
    if ('verified' in payload && typeof payload.verified !== 'boolean') {
      return res.status(400).json({ error: 'verified must be true or false' });
    }
    const verified = payload.verified !== false;
    // A VERIFY NAMES THE LISTING THAT WAS CHECKED. The decision used to carry
    // only the profile id, and an owner can re-point their claim at any
    // unverified place id whenever they like (PUT /api/venue-profile resets
    // verified and the pending request, and a fresh request is one press). So
    // an owner who really runs place A could ask to be verified, switch the
    // claim to a competitor's place B, ask again, and an admin who checked A
    // (from a console loaded a minute earlier, or from the request email) made
    // them the verified owner of B: the badge, B's public live number, replies
    // under B's name and B's incoming-flocks feed, with B's real owner then
    // refused as "already claimed".
    let reviewedPlaceId = null;
    if (verified) {
      if (!('googlePlaceId' in payload)) {
        return res.status(400).json({
          error: 'Nothing was changed. This verify did not say which Google listing you checked. Reload the moderation console and verify again. Sending it by hand? Add googlePlaceId, the place id you checked.',
          code: 'PLACE_ID_REQUIRED',
        });
      }
      reviewedPlaceId = payload.googlePlaceId;
      if (reviewedPlaceId !== null
        && (typeof reviewedPlaceId !== 'string' || reviewedPlaceId.length === 0 || reviewedPlaceId.length > 255)) {
        return res.status(400).json({ error: 'googlePlaceId must be the place id you checked, or null' });
      }
    }
    const reason = payload.reason;
    if (reason !== undefined && reason !== null) {
      if (typeof reason !== 'string') {
        return res.status(400).json({ error: 'reason must be text' });
      }
      if (reason.length > 1000) {
        return res.status(400).json({ error: 'reason is too long (max 1000 characters)' });
      }
    }
    // the `audit` CTE. This route flips the gate on who may speak as
    // a business (the public badge, promotions, review replies all key off
    // `verified`) and until now recorded nothing in either direction — the only
    // state-changing admin route with no moderation_actions row. The INSERT
    // rides INSIDE the same statement as the UPDATE rather than in a second
    // query or a client transaction, so the flip and its record land together
    // or not at all — the same doctrine as the takedown transaction above, at
    // the cost of zero extra round trips (and the venueTierGate tests hold the
    // route to exactly one statement). Reading FROM upd is what keeps the log
    // honest: a refused conflict or a missing profile produces no upd row and
    // therefore no audit row claiming work nobody did.
    const result = await pool.query(
      `WITH target AS (
         SELECT id, user_id, google_place_id FROM venue_profiles WHERE id = $2
       ),
       blocked AS (
         SELECT other.user_id
         FROM venue_profiles other
         JOIN target t ON other.google_place_id = t.google_place_id
         WHERE $1::boolean = true
           AND t.google_place_id IS NOT NULL
           AND other.verified = true
           AND other.id <> t.id
         LIMIT 1
       ),
       upd AS (
         -- The pending request clears in BOTH directions: verifying fulfils
         -- it, and un-verifying (or declining) is a decision made, so leaving
         -- the timestamp would tell the owner a human still has it and keep a
         -- decided claim at the front of the queue above people still waiting.
         UPDATE venue_profiles SET verified = $1, verification_requested_at = NULL, updated_at = NOW()
         WHERE id = $2 AND NOT EXISTS (SELECT 1 FROM blocked)
           -- The place the admin checked (see reviewedPlaceId above). Read
           -- against the row being written, not the snapshot in target, so a
           -- switch that commits while this statement waits on the row lock
           -- still stops the grant.
           AND ($1::boolean = false OR google_place_id IS NOT DISTINCT FROM $5::varchar)
         RETURNING id, business_name, verified
       ),
       audit AS (
         INSERT INTO moderation_actions (moderator_id, target_user_id, action, content_type, content_id, reason)
         SELECT $3, t.user_id,
                CASE WHEN $1::boolean THEN 'venue_verified' ELSE 'venue_unverified' END,
                'venue_profile', t.id, $4
         FROM upd u JOIN target t ON t.id = u.id
       ),
       -- A STRIPE PLAN THIS DECISION STARTS SERVING IS DELIVERED NOW. The
       -- resolver serves a Stripe grant the moment its claim is verified
       -- for the grant's listing, with no Stripe event, and only the writer
       -- recorded delivery, so a plan served this way still read as never
       -- delivered and a late or resent checkout refunded it
       -- (services/venueBilling.js fulfillVenueCheckout). The mark rides in
       -- this statement, with the grant, on the same terms the resolver
       -- serves it: a live Stripe grant for Roost, unexpired, bound to the
       -- listing checked or to none. Never over a refusal: fulfillment marks
       -- the same row refused only while it was never served, so whichever
       -- lands first stands.
       served AS (
         UPDATE venue_stripe_subscriptions vss SET served_at = NOW()
           FROM upd u
           JOIN target t ON t.id = u.id
           JOIN venue_subscriptions vs ON vs.user_id = t.user_id
          WHERE $1::boolean = true
            AND vss.stripe_subscription_id = vs.stripe_subscription_id
            AND vss.user_id = t.user_id
            AND vss.served_at IS NULL
            AND vss.refused_at IS NULL
            AND vs.source = 'stripe'
            AND vs.tier IN ('premium', 'pro')
            AND vs.status IN ('active', 'trialing', 'past_due')
            AND (vs.expires_at IS NULL OR vs.expires_at > NOW())
            AND (vs.google_place_id IS NULL OR vs.google_place_id = $5::varchar)
         RETURNING vss.stripe_subscription_id
       )
       SELECT u.id, u.business_name, u.verified,
              t.google_place_id,
              -- The owner, so the decision can be told to the person it is
              -- about. Joined into the SAME statement rather than fetched
              -- afterwards: this route is deliberately one query (the
              -- venueTierGate tests hold it to that) and a second SELECT for an
              -- address would be a second chance to fail between the write and
              -- the notice.
              ou.email AS owner_email,
              ou.name AS owner_name,
              -- And whose plan the notice describes (roostIsOnFor above).
              t.user_id AS owner_user_id,
              (SELECT user_id FROM blocked) AS conflict_user_id,
              -- Why a refusal was a refusal, both read in this statement.
              -- place_changed: the claim names another listing than the one
              -- checked. place_taken: another account holds the place. With
              -- neither, the row moved under the write itself (a switch or a
              -- delete that committed while this waited), which is a changed
              -- claim too.
              ($1::boolean AND t.google_place_id IS DISTINCT FROM $5::varchar) AS place_changed,
              EXISTS (SELECT 1 FROM blocked) AS place_taken,
              -- Every Stripe customer a Roost plan of the owner is on record
              -- with, read in this same statement, so a decision that takes
              -- the claim away can stop its billing without a second query
              -- (services/venueBilling.js stopRoostForRevokedClaim).
              ARRAY(SELECT c.customer_id FROM (
                      SELECT vp2.stripe_customer_id AS customer_id FROM venue_profiles vp2 WHERE vp2.id = t.id
                      UNION ALL
                      SELECT vs.stripe_customer_id FROM venue_subscriptions vs WHERE vs.user_id = t.user_id
                      UNION ALL
                      SELECT vss.stripe_customer_id FROM venue_stripe_subscriptions vss WHERE vss.user_id = t.user_id
                    ) c WHERE c.customer_id IS NOT NULL) AS roost_customers
       FROM target t
       LEFT JOIN upd u ON true
       LEFT JOIN users ou ON ou.id = t.user_id`,
      [verified, profileId, req.user.id, reason || null, reviewedPlaceId]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Venue profile not found' });
    const row = result.rows[0];
    if (row.id == null && (row.place_changed === true || row.place_taken === false)) {
      return res.status(409).json({
        error: row.place_changed === true
          ? `This claim now names ${row.google_place_id ? `Google place ${row.google_place_id}` : 'no Google listing'}, not the one you checked. Nothing was changed. Reload the claim and check the listing it names now.`
          : 'This claim changed after you loaded it. Nothing was changed. Reload the claim and check it again.',
        code: 'CLAIM_CHANGED',
        googlePlaceId: row.google_place_id ?? null,
        reviewedPlaceId,
      });
    }
    if (row.id == null) {
      const who = row.conflict_user_id != null ? `Another account (user ${row.conflict_user_id})` : 'Another account';
      return res.status(409).json({
        error: `${who} is already the verified owner of Google place ${row.google_place_id}. Un-verify that claim first.`,
        code: 'PLACE_ALREADY_VERIFIED',
        conflictUserId: row.conflict_user_id ?? null,
        googlePlaceId: row.google_place_id,
      });
    }

    // Expired and cancelled now, immediately rather than at the period end
    // (services/venueBilling.js stopRoostForRevokedClaim says why that is the fairer of
    // the two).
    let roost = null;
    if (!verified && row.owner_user_id != null) {
      try {
        roost = await venueBilling.stopRoostForRevokedClaim(row.owner_user_id, {
          customerIds: Array.isArray(row.roost_customers) ? row.roost_customers : [],
        });
      } catch (err) {
        console.error(`[venue-verification] profile #${row.id}: the claim was revoked but its Roost billing was not stopped (${err.message}). Send the same decision again.`);
        res.status(502).json({
          error: 'The claim is no longer verified, but its Roost plan could not be stopped at Stripe just now. Send the same decision again to finish it.',
          code: 'ROOST_NOT_STOPPED',
          id: row.id,
          verified: row.verified,
        });
        notifyVerificationDecided(row).catch((notifyErr) => console.error(
          `[venue-verification] profile #${row.id}: telling the owner failed (${notifyErr.message}).`
        ));
        return;
      }
    }
    const stopped = roost && (roost.checkoutsExpired > 0 || roost.subscriptionsCancelled.length > 0);
    res.json({ id: row.id, business_name: row.business_name, verified: row.verified, ...(stopped ? { roost } : {}) });

    // Tell the owner, AFTER the response, on both outcomes.
    notifyVerificationDecided(row).catch((err) => console.error(
      `[venue-verification] profile #${row.id}: telling the owner failed (${err.message}). `
      + 'The decision itself is committed and recorded in moderation_actions.'
    ));
  } catch (err) {
    // Two admins verifying rival claims on the same place at the same instant both see an
    // empty `blocked`, and the unique index decides.
    if (err && err.code === '23505') {
      return res.status(409).json({
        error: 'Another account is already the verified owner of that Google place. Un-verify that claim first.',
        code: 'PLACE_ALREADY_VERIFIED',
      });
    }
    console.error('Admin verify venue error:', err);
    res.status(500).json({ error: 'Failed to update verification' });
  }
});

// Change it here and in VENUE-PRICING.md together, or the offer and the code stop being
// the same promise.
const FOUNDING_COMP_MONTHS = 6;

// The machine-readable WHY of a grant.
const GRANT_REASONS = ['founding_comp', 'paid', 'admin', 'demo'];

const MAX_GRANT_DAYS = 1095; // three years. Longer than that, say null and mean it.

// Calendar months, not 30-day blocks: "free until February" is the promise the venue
// heard, and 183 days is not that sentence.
function monthsFromNow(months) {
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() + months);
  return d;
}

// POST /api/admin/venues/:userId/tier — comp or change a venue's tier
// (VENUE-BILLING.md Phase 0: tier is server-written only; this is the manual
// path for demos and hand-sold venues until Stripe self-serve exists).
//
// ONE STATEMENT WRITES THREE THINGS, and that is load-bearing: the cache
// (venue_profiles.tier), the grant the gate actually reads (venue_subscriptions,
// migration 040) and the durable audit row. A tier that exists in one of those
// and not the others is the bug this route is most likely to grow, so they must
// not be three round trips that can half-fail.
router.post('/venues/:userId/tier', async (req, res) => {
  try {
    const { tier, reason, grantReason, expiresAt, durationDays } = req.body || {};
    if (!['free', 'premium', 'pro'].includes(tier)) {
      return res.status(400).json({ error: 'tier must be free, premium, or pro' });
    }
    if (grantReason !== undefined && grantReason !== null && !GRANT_REASONS.includes(grantReason)) {
      return res.status(400).json({ error: 'grantReason must be one of ' + GRANT_REASONS.join(', ') });
    }
    // Two ways to say the same thing, so saying both is a mistake worth
    // refusing rather than quietly resolving in one of their favours.
    if (expiresAt !== undefined && durationDays !== undefined) {
      return res.status(400).json({ error: 'send expiresAt or durationDays, not both' });
    }

    const expirySpecified = expiresAt !== undefined || durationDays !== undefined;
    let endsAt = null;
    if (durationDays !== undefined) {
      if (!Number.isInteger(durationDays) || durationDays < 1 || durationDays > MAX_GRANT_DAYS) {
        return res.status(400).json({ error: 'durationDays must be a whole number of days from 1 to ' + MAX_GRANT_DAYS });
      }
      endsAt = new Date(Date.now() + durationDays * 86400000);
    } else if (expiresAt !== undefined && expiresAt !== null) {
      if (typeof expiresAt !== 'string') {
        return res.status(400).json({ error: 'expiresAt must be an ISO date string or null' });
      }
      const parsed = new Date(expiresAt);
      if (Number.isNaN(parsed.getTime())) {
        return res.status(400).json({ error: 'expiresAt must be an ISO date string or null' });
      }
      // A grant that has already expired is not a grant, it is a downgrade
      // written the confusing way. Say tier free instead.
      if (parsed.getTime() <= Date.now()) {
        return res.status(400).json({ error: 'expiresAt is in the past. To remove a tier, set tier to free.' });
      }
      endsAt = parsed;
    }

    // The founding default, applied ONLY when nobody named a date, and only to a grant
    // that does not already have one (the COALESCE in the upsert).
    const foundingDefault = !expirySpecified && grantReason === 'founding_comp' && tier !== 'free';
    if (foundingDefault) endsAt = monthsFromNow(FOUNDING_COMP_MONTHS);
    if (reason !== undefined && reason !== null) {
      if (typeof reason !== 'string') {
        return res.status(400).json({ error: 'reason must be text' });
      }
      if (reason.length > 1000) {
        return res.status(400).json({ error: 'reason is too long (max 1000 characters)' });
      }
    }
    // A non-numeric :userId reached Postgres as NaN and came back a 500; users.id
    // is an integer key, so a non-digit id names no venue owner — 404, not 500.
    const targetUserId = serialId(req.params.userId);
    if (targetUserId === null) return res.status(404).json({ error: 'Venue profile not found' });
    // The tri-state above preserves the stored date when nobody named one, which is right
    // while the grant is live.
    const needsLiveGrant = !expirySpecified && !foundingDefault && tier !== 'free';
    const result = await pool.query(
      `WITH old AS (
         SELECT user_id, tier, verified FROM venue_profiles WHERE user_id = $2
       ),
       lapsed AS (
         SELECT expires_at FROM venue_subscriptions
          WHERE user_id = $2 AND expires_at IS NOT NULL AND expires_at <= NOW()
       ),
       live AS (
         SELECT 1 FROM venue_subscriptions
          WHERE user_id = $2 AND status = 'active' AND (expires_at IS NULL OR expires_at > NOW())
       ),
       upd AS (
         UPDATE venue_profiles SET tier = $1, updated_at = NOW()
         FROM old
         WHERE venue_profiles.user_id = old.user_id
           AND ($1 = 'free' OR old.verified = true)
           AND NOT ($10::boolean AND EXISTS (SELECT 1 FROM lapsed))
           AND NOT ($10::boolean AND NOT EXISTS (SELECT 1 FROM live))
         RETURNING venue_profiles.id, venue_profiles.business_name, venue_profiles.tier, old.tier AS old_tier,
                   venue_profiles.google_place_id
       ),
       -- The grant is for the listing the claim names now (migration 119): a
       -- comp given to one venue is not served to the next venue the claim is
       -- re-pointed at (services/venueEntitlements.js grantForAnotherListing).
       granted AS (
         INSERT INTO venue_subscriptions
           (user_id, tier, source, status, granted_reason, granted_at, granted_by, expires_at, google_place_id, updated_at)
         SELECT $2, $1, $9, 'active', $8, NOW(), $3, $5::timestamptz, upd.google_place_id, NOW() FROM upd
         ON CONFLICT (user_id) DO UPDATE SET
           tier = EXCLUDED.tier,
           source = EXCLUDED.source,
           status = 'active',
           granted_reason = EXCLUDED.granted_reason,
           granted_at = NOW(),
           granted_by = EXCLUDED.granted_by,
           google_place_id = EXCLUDED.google_place_id,
           expires_at = CASE
             WHEN $1 = 'free' THEN NULL
             -- An explicit null is a grant with no end date. GREATEST skips a
             -- NULL, so this has to be answered before it.
             WHEN $6 AND EXCLUDED.expires_at IS NULL THEN NULL
             -- A grant written over a LIVE Stripe grant never ends before it.
             -- The venue has paid through that date, and nothing takes the
             -- row back for Stripe until the subscription's next event, which
             -- for a yearly plan can be months after a shorter grant ends:
             -- the venue would be served free while being billed, and
             -- checkout would refuse it as already holding Roost. Later than
             -- the Stripe end, the grant's own date stands, which is also why
             -- a founding comp over a monthly payer runs its six months
             -- rather than the few days left in the period. Only a period
             -- that is PAID counts: past_due is a renewal Stripe could not
             -- collect, so its end date is not a date the venue paid through,
             -- and the grant's own date stands over it.
             WHEN $6 OR ($7 AND venue_subscriptions.source = 'stripe') THEN GREATEST(
               EXCLUDED.expires_at,
               CASE WHEN venue_subscriptions.source = 'stripe'
                     AND venue_subscriptions.status IN ('active', 'trialing')
                     AND venue_subscriptions.expires_at > NOW()
                    THEN venue_subscriptions.expires_at END)
             -- A founding re-grant fills in a MISSING end date and never
             -- replaces a live one; a lapsed one counts as missing.
             WHEN $7 THEN COALESCE(
               CASE WHEN venue_subscriptions.expires_at > NOW() THEN venue_subscriptions.expires_at END,
               EXCLUDED.expires_at)
             ELSE venue_subscriptions.expires_at
           END,
           updated_at = NOW()
         RETURNING user_id, expires_at, granted_reason
       ),
       audit AS (
         INSERT INTO moderation_actions (moderator_id, target_user_id, action, content_type, content_id, reason)
         SELECT $3, $2, 'tier_changed', 'venue_profile', u.id,
                'tier ' || COALESCE(u.old_tier, 'free') || ' -> ' || u.tier || COALESCE(': ' || $4::text, '')
                  || COALESCE(' (until ' || to_char(g.expires_at, 'YYYY-MM-DD') || ')', '')
         FROM upd u LEFT JOIN granted g ON g.user_id = $2
       )
       SELECT u.id, u.business_name, u.tier, g.expires_at, g.granted_reason,
              (SELECT expires_at FROM lapsed) AS lapsed_at,
              EXISTS (SELECT 1 FROM live) AS has_live
         FROM old o
         LEFT JOIN upd u ON true
         LEFT JOIN granted g ON true`,
      [tier, targetUserId, req.user.id, reason || null, endsAt, expirySpecified, foundingDefault,
        grantReason || (tier === 'free' ? null : 'admin'),
        grantReason === 'founding_comp' ? 'comp' : 'admin',
        needsLiveGrant]
    );
    // No `old` row at all: this user has no venue profile.
    if (result.rows.length === 0) return res.status(404).json({ error: 'Venue profile not found' });
    // The grant on file has ended and nobody said when the new one does: the
    // `lapsed` CTE stopped the write. Say when it ended and what to send.
    const { lapsed_at: lapsedAt, has_live: hasLive, ...row } = result.rows[0];
    if ((row.id === null || row.id === undefined) && needsLiveGrant && lapsedAt) {
      return res.status(400).json({
        error: `The previous grant ended on ${new Date(lapsedAt).toISOString().slice(0, 10)}. Send expiresAt or durationDays to start a new one.`,
      });
    }
    // Explicit null stays the one permanent-grant path.
    if ((row.id === null || row.id === undefined) && needsLiveGrant && !hasLive) {
      return res.status(400).json({
        error: 'This venue has no live paid grant to keep. Send expiresAt or durationDays to start one, or expiresAt: null for a permanent grant.',
      });
    }
    // VENUE-BILLING.md states the rule three times because it is the one that costs money
    // if missed.
    if (row.id === null || row.id === undefined) {
      return res.status(409).json({
        error: 'This venue is not verified yet. Verify the claim before granting a paid tier.',
        code: 'VENUE_NOT_VERIFIED',
      });
    }
    res.json(row);
  } catch (err) {
    console.error('Admin venue tier error:', err);
    res.status(500).json({ error: 'Failed to update tier' });
  }
});

// GET /api/admin/moderation-actions — audit log
router.get('/moderation-actions', async (req, res) => {
  try {
    // A bound boolean, not string-built SQL.
    const includeEvidence = req.query.include_evidence === 'true';
    const result = await pool.query(
      `SELECT ma.*, mod.name AS moderator_name, tu.name AS target_user_name
       FROM moderation_actions ma
       LEFT JOIN users mod ON mod.id = ma.moderator_id
       LEFT JOIN users tu ON tu.id = ma.target_user_id
       WHERE ($1::boolean OR ma.action <> 'evidence_viewed')
       ORDER BY ma.created_at DESC LIMIT 200`,
      [includeEvidence]
    );
    res.json({ actions: result.rows });
  } catch (err) {
    console.error('Admin audit log error:', err);
    res.status(500).json({ error: 'Failed to fetch audit log' });
  }
});

// GET /api/admin/costs — what Flock costs, in three clearly separated kinds
//
// WHAT THE NUMBERS ARE WORTH, said here as well as in the payload, because
// somebody will read this route before they read the panel:
//   * The Postgres ledgers (advisor_spend, advisor_venue_spend,
//     venue_digest_sends) are durable. They survive deploys and replicas and
//     they add up over a month.
const costModel = require('../services/costModel');
// The owner's money hub: revenue, costs, prices and the expense list. See the
// routes at the bottom of this file and services/moneyHub.js.
const moneyHub = require('../services/moneyHub');
// boolFlag is the one reader of PAYWALL_ENABLED and VENUE_BILLING_ENABLED, so the
// plans block below reports the same truth the entitlement gates enforce.
const { boolFlag } = require('../services/entitlements');
const birdieUsage = require('../services/birdieUsage');
const { placesBudgetStatus } = require('../utils/placesBudget');
const { visionBudgetStatus } = require('../utils/visionBudget');
const { weatherBudgetStatus } = require('../services/weatherService');
const advisorPhrasing = require('../services/advisorPhrasing');
const advisorPrompt = require('../services/advisorPrompt');
const advisorFreeText = require('../services/advisorFreeText');

// A constant rather than a query because nothing has ever been charged, so there is no
// row anywhere that knows it.
const VENUE_PRICE_USD = 99;

// The per-venue spend table is one row per venue per day. Bounded like every
// other list on this router.
const COST_VENUE_LIMIT = 25;

// The estimator convention shared by birdieUsage and advisorPhrasing.
const COST_CHARS_PER_TOKEN = 4;

// Never let one broken meter take the panel down with it.
function meterOrNull(read) {
  try {
    const v = read();
    return Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

// The same guard for a meter that reads a block rather than one count, and it exists
// because meterOrNull silently ate one.
function meterBlockOrNull(read) {
  try {
    const v = read();
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

// Validation is by hand, like the tier route above; the expense routes at the bottom of
// this file use express-validator.
router.post('/costs/reconciled', async (req, res) => {
  try {
    const { id, usdPerMonth, asOf, note } = req.body || {};
    const known = costModel.RECONCILED.lines.map((l) => l.id);
    if (typeof id !== 'string' || !known.includes(id)) {
      return res.status(400).json({ error: 'id must be one of ' + known.join(', ') });
    }
    // A missing amount is a refusal, and a bill of nothing has to be typed as 0 on
    // purpose.
    if (usdPerMonth === null || usdPerMonth === undefined || usdPerMonth === '' || typeof usdPerMonth === 'boolean') {
      return res.status(400).json({ error: 'usdPerMonth is required' });
    }
    const usd = Number(usdPerMonth);
    if (!Number.isFinite(usd) || usd < 0 || usd > 100000) {
      return res.status(400).json({ error: 'usdPerMonth must be a number from 0 to 100000' });
    }
    if (typeof asOf !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(asOf) || Number.isNaN(Date.parse(asOf + 'T00:00:00Z'))) {
      return res.status(400).json({ error: 'asOf must be a date, YYYY-MM-DD' });
    }
    if (asOf > businessToday()) {
      return res.status(400).json({ error: 'asOf cannot be in the future' });
    }
    const cleanNote = typeof note === 'string' && note.trim() ? note.trim().slice(0, 500) : null;
    // A forwarded receipt saves through the same statement (services/receiptInbox.js).
    const codeLine = costModel.RECONCILED.lines.find((l) => l.id === id);
    await pool.query(
      costModel.RECONCILED_SAVE_SQL,
      [id, Math.round(usd * 100) / 100, asOf, cleanNote, req.user.id,
        codeLine ? codeLine.usdPerMonth : null, codeLine ? codeLine.asOf : null]
    );
    const reconciled = await costModel.readReconciled(pool);
    res.json({ success: true, reconciled });
  } catch (err) {
    console.error('Record reconciled cost error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// "Today" for a reconciliation date is the business's day, not the UTC day.
function businessToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

router.get('/costs', async (req, res) => {
  const today = businessToday();
  const reconciledBlock = await costModel.readReconciled(pool);

  // -- In-memory meters, turned into plain counts -----------------------------
  const birdieTokensToday = meterOrNull(() => birdieUsage.geminiSpendStatus(null).globalUsed);
  const placesCallsToday = meterOrNull(() => placesBudgetStatus(null).globalUsed);
  // The photo proxy's share of that same in-memory count. The durable photo
  // count below is the whole UTC day, so it cannot be subtracted from a ledger
  // that started again at the last deploy; this one can.
  const placesPhotoCallsThisProcess = meterOrNull(() => placesBudgetStatus(null).photoUsed);
  // The photo meter is no longer in this list: it moved out of memory and into
  // places_photo_spend, so it reads with the durable ledgers below.
  const visionCallsToday = meterOrNull(() => visionBudgetStatus(null).globalUsed);
  const weatherCallsToday = meterOrNull(() => weatherBudgetStatus().dailyUsed);
  const ticketmasterCallsToday = meterOrNull(() => require('./events').budgetStatus().globalUsed);
  const nightContextCallsToday = meterOrNull(
    () => require('../services/nightContext').nightContextBudgetStatus().globalUsed
  );
  const crowdEventCallsToday = meterOrNull(
    () => require('../services/mlPredictor').eventBudgetStatus().globalUsed
  );

  // Display only, never a gate, same rule as every meter above it.
  const predictionCoverage = meterBlockOrNull(
    () => require('../services/mlPredictor').predictionCoverage()
  );

  // Durable ledgers Each read is independent: one unavailable table leaves that line
  // unmeasured rather than emptying the panel.
  const safe = async (fn) => {
    try {
      return await fn();
    } catch (err) {
      console.error('Admin costs: a ledger read failed:', err.message);
      return null;
    }
  };

  // Google Place Photos, from the durable ledger.
  const photoSpend = await safe(() => require('../services/photoStore').photoSpendStatus());

  const advisorSpend = await safe(async () => {
    const r = await pool.query(
      `SELECT
         COALESCE(SUM(tokens) FILTER (WHERE day = CURRENT_DATE), 0)                       AS today,
         COALESCE(SUM(tokens) FILTER (WHERE day >= DATE_TRUNC('month', CURRENT_DATE)), 0) AS month
       FROM advisor_spend`
    );
    const row = r.rows[0] || {};
    return { today: Number(row.today) || 0, month: Number(row.month) || 0 };
  });

  const venueSpend = await safe(async () => {
    const r = await pool.query(
      `SELECT venue_user_id,
              SUM(tokens)::bigint AS tokens,
              SUM(answers)::int   AS answers,
              SUM(questions)::int AS questions
         FROM advisor_venue_spend
        WHERE day >= DATE_TRUNC('month', CURRENT_DATE)
        GROUP BY venue_user_id
        ORDER BY tokens DESC
        LIMIT ${COST_VENUE_LIMIT}`
    );
    return (r.rows || []).map((v) => ({
      venueUserId: v.venue_user_id,
      tokens: Number(v.tokens) || 0,
      answers: Number(v.answers) || 0,
      questions: Number(v.questions) || 0,
    }));
  });

  const digestEmailsMonth = await safe(async () => {
    const r = await pool.query(
      `SELECT COUNT(*)::int AS n FROM venue_digest_sends
        WHERE sent_at >= DATE_TRUNC('month', CURRENT_DATE)`
    );
    return Number(r.rows[0] && r.rows[0].n) || 0;
  });

  // Seven days of push_sends, grouped by type and outcome.
  const pushDelivery = await safe(async () => {
    const stats = await pushDeliveryStats(7);
    return { ...stats, configured: isPushConfigured() };
  });

  const payingVenues = await safe(async () => {
    const r = await pool.query(
      `SELECT COUNT(*)::int AS n FROM venue_subscriptions
        WHERE granted_reason = 'paid'
          AND status IN ('active', 'trialing', 'past_due')
          AND (expires_at IS NULL OR expires_at > NOW())`
    );
    return Number(r.rows[0] && r.rows[0].n) || 0;
  });

  // A zero on any of these rows is ambiguous on its own and the flags are what
  // disambiguate it.
  const venueTierCounts = await safe(async () => {
    const r = await pool.query(
      `SELECT tier, COUNT(*)::int AS n FROM venue_profiles GROUP BY tier`
    );
    const out = { free: 0, premium: 0, pro: 0 };
    for (const row of r.rows) {
      if (row.tier && Object.prototype.hasOwnProperty.call(out, row.tier)) {
        out[row.tier] = Number(row.n) || 0;
      }
    }
    out.total = r.rows.reduce((s, row) => s + (Number(row.n) || 0), 0);
    return out;
  });

  const consumerPremium = await safe(async () => {
    const r = await pool.query(
      `SELECT COUNT(*)::int AS n FROM users WHERE is_premium = true`
    );
    return Number(r.rows[0] && r.rows[0].n) || 0;
  });

  // The advisor's own shape, read from the modules that own it Not restated here.
  const advisorPromptTokens = Math.ceil(advisorPrompt.SYSTEM_PROMPT.length / COST_CHARS_PER_TOKEN);
  const advisorMaxOutputTokens = advisorPhrasing.ADVISOR_MAX_OUTPUT_TOKENS;
  // The free-text half of the same surface.
  const advisorAdvicePromptTokens = Math.ceil(advisorPrompt.ADVICE_SYSTEM_PROMPT.length / COST_CHARS_PER_TOKEN);
  const advisorAdviceMaxOutputTokens = advisorFreeText.ADVICE_MAX_OUTPUT_TOKENS;
  const advisorModel = advisorPhrasing.advisorModel();
  const birdieModel = process.env.BIRDIE_MODEL || 'gemini-3.5-flash-lite';

  // -- COUNTS go to the observed builder. No limit is in this object. ---------
  const observed = costModel.buildObserved({
    onDate: today,
    birdieTokensToday,
    birdieModel,
    advisorTokensToday: advisorSpend ? advisorSpend.today : null,
    advisorTokensMonth: advisorSpend ? advisorSpend.month : null,
    advisorModel,
    advisorPromptTokens,
    advisorMaxOutputTokens,
    placesCallsToday,
    placesPhotoCallsThisProcess,
    placesPhotoCallsToday: photoSpend ? photoSpend.dayUsed : null,
    placesPhotoCallsMonth: photoSpend ? photoSpend.monthUsed : null,
    placesPhotoBudget: photoSpend ? photoSpend.limits : null,
    visionCallsToday,
    weatherCallsToday,
    ticketmasterCallsToday,
    nightContextCallsToday,
    crowdEventCallsToday,
    digestEmailsMonth,
  });

  // -- LIMITS go to the worst-case builder. No count is in this object. -------
  const worstCase = costModel.buildWorstCase({
    onDate: today,
    birdieGlobalDailyTokens: birdieUsage.GLOBAL_DAILY_TOKENS,
    birdieModel,
    advisorGlobalDailyTokens: advisorPhrasing.ADVISOR_GLOBAL_DAILY_TOKENS,
    advisorPerVenueDailyTokens: advisorPhrasing.PER_VENUE_DAILY_TOKENS,
    advisorModel,
    advisorPromptTokens,
    advisorMaxOutputTokens,
    advisorAdvicePromptTokens,
    advisorAdviceMaxOutputTokens,
    placesGlobalDaily: placesBudgetStatus(null).limits.globalDaily,
    visionGlobalDaily: visionBudgetStatus(null).limits.globalDaily,
    weatherDaily: weatherBudgetStatus().limits.daily,
    ticketmasterGlobalDaily: meterOrNull(() => require('./events').budgetStatus().limits.globalDaily),
    crowdEventGlobalDaily: meterOrNull(
      () => require('../services/mlPredictor').eventBudgetStatus().limits.globalDaily
    ),
    nightContextGlobalDaily: meterOrNull(
      () => require('../services/nightContext').nightContextBudgetStatus().limits.globalDaily
    ),
  });

  // The busiest venue this month is the one worth pricing, because it is the only one
  // whose number is not zero.
  const topVenue = venueSpend && venueSpend.length > 0 ? venueSpend[0] : null;

  const venueUnitEconomics = costModel.buildVenueUnitEconomics({
    onDate: today,
    priceUsd: VENUE_PRICE_USD,
    perVenueDailyTokens: advisorPhrasing.PER_VENUE_DAILY_TOKENS,
    advisorModel,
    advisorPromptTokens,
    advisorMaxOutputTokens,
    // The free-text half of the same surface: the highest output fraction of
    // any advisor call, and what sets the top of the per-venue cost band.
    advisorAdvicePromptTokens,
    advisorAdviceMaxOutputTokens,
    observedTokensMonth: topVenue ? topVenue.tokens : null,
  });

  const fixed = costModel.buildFixed();

  // Is Cloud Vision actually reachable on the project its key belongs to.
  const visionProvider = await safe(() => require('../utils/moderation').probeVisionEnabled());

  // The expense list, reduced to what this panel shows.
  const expenseRows = await safe(() => moneyHub.readExpenses(pool));
  const expenses = moneyHub.costsLedger({
    expenses: expenseRows || [],
    reconciled: reconciledBlock,
    month: moneyHub.monthOf(moneyHub.ymdIn(moneyHub.HUB_TZ)),
    readError: expenseRows ? null : 'The expense list could not be read.',
  });

  res.json({
    generatedAt: new Date().toISOString(),
    observed,
    worstCase,
    fixed,
    venueUnitEconomics,
    watchlist: costModel.WATCHLIST,
    reconciled: reconciledBlock,
    // EVERY group on the rate card, not the three that happened to be named here.
    rates: {
      checked: Object.fromEntries(
        Object.entries(costModel.RATES).map(([k, v]) => [k, v.checked])
      ),
      sources: Object.fromEntries(
        Object.entries(costModel.RATES).map(([k, v]) => [k, v.source])
      ),
    },
    // The photo budget, whole, because it is the one ceiling in this panel that a person
    // is expected to RAISE rather than merely watch.
    photoBudget: photoSpend,
    // How often the trained model actually answers, at the top level, because it is not a
    // cost.
    predictionCoverage,
    // Every outside thing Flock depends on, including the ones that cost nothing.
    dependencies: costModel.buildDependencies({
      onDate: today,
      birdieModel,
      advisorModel,
    }),
    // The photo brake is passed as a LIMIT, read from the constant rather than from the
    // ledger status, so it still arrives when Postgres is down.
    googleQuotas: costModel.buildGoogleQuotas({
      photoBurstPerDay: require('../services/photoStore').PHOTO_FETCH_BURST_PER_DAY,
    }),
    expenses,
    // Whether images can be screened at all right now.
    visionProvider,
    pushDelivery,
    venues: {
      paying: payingVenues,
      priceUsd: VENUE_PRICE_USD,
      withRoostSpendThisMonth: venueSpend ? venueSpend.length : null,
      perVenue: venueSpend,
    },
    plans: {
      // The venue side: a free venue account and Roost at VENUE_PRICE_USD, stored as tier
      // 'pro' (VENUE-PRICING.md section 4).
      venueTiers: venueTierCounts,
      venuePriceUsd: VENUE_PRICE_USD,
      venueBillingEnforced: boolFlag('VENUE_BILLING_ENABLED'),
      // What Roost actually gates today, named by route rather than by
      // brochure. These are the only requirePro call sites in the codebase.
      proGates: [
        'GET /api/venue/advisor/cards',
        'GET /api/venue/advisor/questions',
        'POST /api/venue/advisor/ask',
        'POST /api/venue/advisor/question',
        'GET /api/venue-dashboard/intelligence',
        'GET /api/venue-dashboard/strip',
        'GET /api/venue-dashboard/this-week',
      ],
      // The consumer side. One writer, routes/revenuecat.js, and it refuses
      // every event while REVENUECAT_WEBHOOK_SECRET is unset.
      consumerPremium,
      consumerPaywallEnabled: boolFlag('PAYWALL_ENABLED'),
      revenuecatConfigured: Boolean(process.env.REVENUECAT_WEBHOOK_SECRET),
    },
    // Said in the payload, not only in the panel, so an API reader cannot miss
    // it either.
    disclaimer:
      'observed is priced from meters and is an estimate of a bill, not a bill. worstCase is what ceilings permit and nothing has ever reached one. reconciled holds the only figures a human has read off a vendor bill.',
  });
});

// GET /api/admin/money. Every dollar in and out on one payload: Stripe and
// RevenueCat for revenue, the cost model plus the expense list for costs, the
// live prices beside every price the code states, BestTime's report on its
// own key beside the plan the code records, the serving model's version and
// its served forecasts against the goal, and the collector's freshness. It
// also lists the steps only the operator can take (a Railway variable, a
// RevenueCat key, an agreement with Apple), checked where the server can see
// them. services/moneyHub.js owns all of it; this route passes the one price
// only this file can read (VENUE_PRICE_USD) and the refresh request.
//
// Admin only, like everything on this router (requireAdmin at the top). The
// three external reads are cached server side for a few minutes, the
// served-forecast check for an hour, and a refresh is honoured only once the
// held answer is a minute old, so reloading the tab cannot turn into a stream
// of vendor requests. Nothing personal is in the payload: counts and sums,
// never a customer's email, name or account id, never the BestTime key, and
// never any variable's value, only whether it is set.
router.get('/money', async (req, res) => {
  try {
    const hub = await moneyHub.buildMoneyHub({
      venuePriceUsd: VENUE_PRICE_USD,
      force: req.query.refresh === '1',
    });
    res.set('Cache-Control', 'no-store');
    res.json(hub);
  } catch (err) {
    console.error('Money hub error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// One row per bill the company pays that costModel.js does not carry: the
// tools the app is built with, legal and company costs, and anything else the
// owner pastes in from his own invoices. Amounts arrive here and nowhere in
// code. Validated with express-validator; the shape checks come first because
// validators coerce, and `["Railway"]` would otherwise pass as a vendor name
// and reach Postgres as an array (the same trap routes/flocks.js documents).
const { body, validationResult } = require('express-validator');
const { stripHtml } = require('../utils/sanitize');

const EXPENSE_IMPORT_MAX = 200;
const EXPENSE_CODE_LINES = moneyHub.codeLineIds();
const isText = (v) => typeof v === 'string';
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function normalizeExpenseBody(req, res, next) {
  if (Array.isArray(req.body)) req.body = { expenses: req.body };
  if (req.body && Array.isArray(req.body.expenses)) {
    req.body.expenses = req.body.expenses.map(moneyHub.normalizeExpenseAliases);
  } else if (isPlainObject(req.body)) {
    req.body = moneyHub.normalizeExpenseAliases(req.body);
  }
  next();
}

// The same rules for one bill (prefix '') and for each bill in an import
// (prefix 'expenses.*.').
function expenseRules(prefix) {
  const f = (name) => body(`${prefix}${name}`);
  // A new chain on every call: an express-validator chain is a builder, and
  // two rules added to one instance would both run twice.
  const whole = () => (prefix ? body(prefix.replace(/\.$/, '')) : body());
  const optionalText = (name, max) => f(name)
    .optional({ values: 'null' })
    .custom(isText).withMessage(`${name} must be text`)
    .bail()
    .customSanitizer(stripHtml)
    .trim()
    .isLength({ max }).withMessage(`${name} must be at most ${max} characters`);
  return [
    whole().custom(isPlainObject).withMessage('Each bill must be an object'),
    f('vendor')
      .custom((v) => isText(v) && v.trim().length > 0).withMessage('vendor is required')
      .bail()
      .customSanitizer(stripHtml)
      .trim()
      .isLength({ min: 1, max: 80 }).withMessage('vendor must be 1 to 80 characters'),
    optionalText('product', 120),
    optionalText('category', 60),
    f('kind')
      .custom((v) => isText(v) && moneyHub.EXPENSE_KINDS.includes(v))
      .withMessage(`kind must be one of ${moneyHub.EXPENSE_KINDS.join(', ')}`),
    f('cadence')
      .custom((v) => isText(v) && moneyHub.EXPENSE_CADENCES.includes(v))
      .withMessage(`cadence must be one of ${moneyHub.EXPENSE_CADENCES.join(', ')}`),
    whole()
      .custom((item) => moneyHub.centsFromInput(item) !== null)
      .withMessage('amount must be dollars from 0 to 10,000,000 with at most two decimals, or amountCents a whole number of cents'),
    f('currency')
      .optional({ values: 'null' })
      .custom((v) => isText(v) && /^[A-Z]{3}$/.test(v)).withMessage('currency must be a three-letter code such as USD'),
    f('lastChargedOn')
      .optional({ values: 'null' })
      .custom(moneyHub.isYmd).withMessage('lastChargedOn must be a date, YYYY-MM-DD')
      .bail()
      .custom((v) => v <= businessToday()).withMessage('lastChargedOn cannot be in the future'),
    f('renewsOn')
      .optional({ values: 'null' })
      .custom(moneyHub.isYmd).withMessage('renewsOn must be a date, YYYY-MM-DD'),
    // The day a bill set to end stops (migration 117). Any date: a bill that
    // already ended is recorded as one.
    f('endsOn')
      .optional({ values: 'null' })
      .custom(moneyHub.isYmd).withMessage('endsOn must be a date, YYYY-MM-DD'),
    f('active').optional({ values: 'null' }).custom((v) => typeof v === 'boolean').withMessage('active must be true or false'),
    f('verified').optional({ values: 'null' }).custom((v) => typeof v === 'boolean').withMessage('verified must be true or false'),
    // Money back rather than a charge (migration 096). The amount stays a
    // positive figure; the flag is what turns it into a subtraction.
    f('isCredit').optional({ values: 'null' }).custom((v) => typeof v === 'boolean').withMessage('isCredit must be true or false'),
    optionalText('note', 500),
    f('replacesLine')
      .optional({ values: 'null' })
      .custom((v) => isText(v) && EXPENSE_CODE_LINES.includes(v))
      .withMessage(`replacesLine must be one of ${EXPENSE_CODE_LINES.join(', ')}`),
    // A refund has no code figure to stand in for, and the table refuses the
    // pair too (business_expenses_credit_line_check), so say it here as a 400.
    whole()
      .custom((item) => !(isPlainObject(item) && item.isCredit === true && item.replacesLine))
      .withMessage('a credit cannot count instead of a code line; leave replacesLine empty'),
    // A one-time charge was paid once and has nothing to end; the table
    // refuses the pair too (business_expenses_ends_on_check).
    whole()
      .custom((item) => !(isPlainObject(item) && item.cadence === 'one_time' && item.endsOn))
      .withMessage('a one-time charge has nothing to end; leave endsOn empty'),
  ];
}

// "Row 3: vendor is required" for an import, the bare message otherwise.
function expenseErrorText(e) {
  const m = /^expenses\[(\d+)\]/.exec(String(e.path || ''));
  return m ? `Row ${Number(m[1]) + 1}: ${e.msg}` : e.msg;
}

function expenseValidationFailure(req, res) {
  const errors = validationResult(req);
  if (errors.isEmpty()) return false;
  const list = [...new Set(errors.array().map(expenseErrorText))];
  res.status(400).json({ error: list[0], errors: list.slice(0, 10) });
  return true;
}

// The list, newest decisions first within each kind. Bounded like every list
// on this router.
router.get('/expenses', async (req, res) => {
  try {
    const expenses = await moneyHub.readExpenses(pool);
    res.set('Cache-Control', 'no-store');
    res.json({ expenses, limit: moneyHub.EXPENSE_LIST_LIMIT });
  } catch (err) {
    console.error('List expenses error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// The list as a CSV, for taxes and an accountant.
router.get('/expenses/export', async (req, res) => {
  try {
    const rows = await moneyHub.readExpenses(pool);
    res.set('Cache-Control', 'no-store');
    if (rows.truncated) {
      return res.status(409).json({ error: `The list has more than ${moneyHub.EXPENSE_LIST_LIMIT} bills, so an export would leave some out.` });
    }
    const today = moneyHub.ymdIn(moneyHub.HUB_TZ);
    res.json({ filename: `flock-expenses-${today}.csv`, rows: rows.length, csv: moneyHub.expensesCsv(rows, today) });
  } catch (err) {
    console.error('Export expenses error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// The same vendor, product and cadence, and the same side (charge or credit), is the same
// bill (business_expenses_bill_key, migrations 080 and 096).
const DUPLICATE_BILL = 'That bill is already on the list: same vendor, product, how often, and charge or credit. Edit that row, or give this one a different product name.';
const isDuplicateBill = (err) => !!err && err.code === '23505' && err.constraint === 'business_expenses_bill_key';

router.post('/expenses', normalizeExpenseBody, expenseRules(''), async (req, res) => {
  try {
    if (expenseValidationFailure(req, res)) return;
    const row = moneyHub.expenseRowFromInput(req.body);
    const r = await pool.query(moneyHub.EXPENSE_INSERT_SQL, [...moneyHub.expenseParams(row), req.user.id]);
    res.status(201).json({ success: true, expense: moneyHub.expenseFromRow(r.rows[0]) });
  } catch (err) {
    if (isDuplicateBill(err)) return res.status(409).json({ error: DUPLICATE_BILL });
    console.error('Create expense error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// The dashboard always holds the full row, so an edit and a deactivate are the same write
// with different fields, and one static statement serves both.
router.put('/expenses/:id', normalizeExpenseBody, expenseRules(''), async (req, res) => {
  try {
    const id = serialId(req.params.id);
    if (!id) return res.status(404).json({ error: 'Expense not found' });
    if (expenseValidationFailure(req, res)) return;
    const row = moneyHub.expenseRowFromInput(req.body);
    const r = await pool.query(moneyHub.EXPENSE_UPDATE_SQL, [id, ...moneyHub.expenseParams(row), req.user.id]);
    if (r.rows.length === 0) return res.status(404).json({ error: 'Expense not found' });
    res.json({ success: true, expense: moneyHub.expenseFromRow(r.rows[0]) });
  } catch (err) {
    if (isDuplicateBill(err)) return res.status(409).json({ error: DUPLICATE_BILL });
    console.error('Update expense error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// For a row entered by mistake. A bill that stopped is deactivated instead,
// which keeps it on the list.
router.delete('/expenses/:id', async (req, res) => {
  try {
    const id = serialId(req.params.id);
    if (!id) return res.status(404).json({ error: 'Expense not found' });
    const r = await pool.query(`DELETE FROM business_expenses WHERE id = $1 RETURNING id`, [id]);
    if (r.rows.length === 0) return res.status(404).json({ error: 'Expense not found' });
    res.json({ success: true, id });
  } catch (err) {
    console.error('Delete expense error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Paste the whole list once.
router.post(
  '/expenses/import',
  normalizeExpenseBody,
  [
    body('expenses')
      .custom((v) => Array.isArray(v) && v.length >= 1 && v.length <= EXPENSE_IMPORT_MAX)
      .withMessage(`expenses must be a list of 1 to ${EXPENSE_IMPORT_MAX} bills`),
    ...expenseRules('expenses.*.'),
  ],
  async (req, res) => {
    try {
      if (expenseValidationFailure(req, res)) return;
      const out = await moneyHub.importExpenses(req.body.expenses, req.user.id);
      res.status(out.inserted.length > 0 ? 201 : 200).json({
        success: true,
        inserted: out.inserted.length,
        updated: out.updated.length,
        expenses: [...out.inserted, ...out.updated],
      });
    } catch (err) {
      console.error('Import expenses error:', err);
      res.status(500).json({ error: 'Server error' });
    }
  }
);

// "Add to the list" writes it as a bill of the kind he picked; "Not a Flock bill" sets it
// aside, and so do later receipts for the same product from the same sender.
const receiptInbox = require('../services/receiptInbox');

router.post(
  '/email-receipts/:id/confirm',
  [
    body('kind')
      .optional({ values: 'null' })
      .custom((v) => isText(v) && moneyHub.EXPENSE_KINDS.includes(v))
      .withMessage(`kind must be one of ${moneyHub.EXPENSE_KINDS.join(', ')}`),
  ],
  async (req, res) => {
    try {
      const id = serialId(req.params.id);
      if (!id) return res.status(404).json({ error: 'Receipt not found' });
      if (expenseValidationFailure(req, res)) return;
      const out = await receiptInbox.confirmReceipt(id, { kind: req.body && req.body.kind ? req.body.kind : 'tooling', userId: req.user.id }, pool);
      if (out.status !== 200) return res.status(out.status).json({ error: out.error });
      res.json({ success: true, expenseId: out.expenseId });
    } catch (err) {
      if (isDuplicateBill(err)) return res.status(409).json({ error: DUPLICATE_BILL });
      console.error('Confirm emailed receipt error:', err);
      res.status(500).json({ error: 'Server error' });
    }
  }
);

router.post('/email-receipts/:id/dismiss', async (req, res) => {
  try {
    const id = serialId(req.params.id);
    if (!id) return res.status(404).json({ error: 'Receipt not found' });
    const out = await receiptInbox.dismissReceipt(id, pool);
    if (out.status !== 200) return res.status(out.status).json({ error: out.error });
    res.json({ success: true, status: out.now });
  } catch (err) {
    console.error('Dismiss emailed receipt error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
// Exposed for __tests__/adminEvidence.test.js, which diffs CONTENT_TEXT_SQL and
// REPORT_TEXT_SOURCES against routes/moderation.js's VALID_CONTENT_TYPES — the
// same drift guard safetyFlow.test.js runs against the migration and
// moderationConsoleContract.test.js runs against the console. A property on the
// router changes nothing about the mount in server.js.
module.exports.__test = {
  CONTENT_TEXT_SQL,
  VENUE_PRICE_USD,
  COST_VENUE_LIMIT,
  REPORT_TEXT_SOURCES,
  REPORT_IMAGE_SOURCES,
  TAKEDOWN_TARGETS,
  FULL_TEXT_MAX,
  QUEUE_LIMIT_DEFAULT,
  QUEUE_LIMIT_MAX,
  QUEUE_OFFSET_MAX,
  // For __tests__/flockTransactionIntegrity.test.js, which checks a moderation
  // action racing an account deletion waits on this statement.
  MODERATION_REPORT_LOCKS_SQL,
};
