const express = require('express');
const { body, validationResult } = require('express-validator');
const pool = require('../config/database');
const { authenticate, requireVerified } = require('../middleware/auth');
// routes/admin.js reads both into the venue verification queue. A value that can
// BE markup on the way into a column is a value nobody downstream can assume is
// text. phone, photoUrl and googlePlaceId keep the plain scalar guard: stripping
// a URL or an id would corrupt it, and each has a stricter rule of its own below.
const { scalarOnly, freeText } = require('../validators/shape');
// ONE definition of "is that a place id", shared with routes/checkin.js,
// routes/flocks.js, routes/feedback.js and sockets/handlers.js. See the note on
// placeIdRule below for why this router is the one that had to adopt it.
const { isPlaceIdShaped } = require('../utils/places');
// ONE definition of "which photo URLs does this app vouch for" — the same helper that
// clamps venue-card and DM-pin photos to our own Places photo proxy.
const { safeVenuePhotoUrl } = require('../utils/venuePayload');
const {
  intakeRules, buildIntakeSet, INTAKE_TEXT_FIELDS,
} = require('../validators/venueIntake');
// Free text from a business account is still free text. Same screen, same
// placement (after freeText's sanitizer has fired, so markup cannot split a
// word past the filter) as the three owner-typed strings on a venue event —
// routes/venueDashboard.js POST /events.
const { rejectIfProfane } = require('../utils/moderation');
// The dashboard has to be able to tell the owner what they hold and until when, and it
// has to be the SAME answer the gate enforces.
const { getVenueEntitlement, venueBillingEnabled } = require('../services/venueEntitlements');
// Whether the Monday digest sends at all (DIGEST_ENABLED).
const { digestEnabled } = require('../services/venueDigest');
// The verification request has to reach a person, not just a column.
const emailService = require('../services/emailService');
// Is the claimed place in the corpus the model runs on?
const {
  checkCorpusMembership, corpusSummary, hasModelBackedData, CORPUS_TTL_MS,
} = require('../services/venueCorpus');

const router = express.Router();
router.use(authenticate);

// MARKUP, BUT NOT A WORDLIST (2026-08-14). The four prose fields go through
// freeText now, so nothing stored here can BE markup. They are deliberately NOT
// run through rejectIfProfane, unlike every personal free-text field in
// routes/users.js and routes/messages.js: this is a business's own name and
// address, chosen by its owner and printed on its door, and content-checker's
// wordlist refuses plenty of real ones. What screens a venue is the human step
// the venue path already has, which is that nothing a venue says reaches a user
// until an admin sets verified (routes/admin.js). A wordlist here would refuse
// honest businesses and catch nothing a person would not.
const MAX_BUSINESS_NAME = 255;
const MAX_CATEGORY = 100;
const MAX_LOCATION = 255;
const MAX_DESCRIPTION = 2000;
const MAX_PLACE_ID = 255;
const MAX_PHOTO_URL = 500;
const MAX_GOALS = 20;
const MAX_GOAL_LEN = 80;
const MAX_HOURS_ROWS = 21;      // 7 days, up to three shifts each
const MAX_HOURS_FIELD = 60;

// How many keys a notificationPrefs object may carry.
const MAX_PREF_KEYS = 12;

const goalsRule = body('goals').optional({ nullable: true }).custom((v) => {
  if (!Array.isArray(v)) throw new Error('Goals must be a list');
  if (v.length > MAX_GOALS) throw new Error(`Too many goals (max ${MAX_GOALS})`);
  for (const g of v) {
    if (typeof g !== 'string' || g.length > MAX_GOAL_LEN) {
      throw new Error(`Each goal must be text under ${MAX_GOAL_LEN} characters`);
    }
  }
  return true;
});

// operating_hours is JSONB: the dashboard writes rows of { days, open, close } and lets
// the owner add as many as they like.
const hoursRule = body('operatingHours').optional({ nullable: true }).custom((v) => {
  if (!Array.isArray(v)) throw new Error('Operating hours must be a list');
  if (v.length > MAX_HOURS_ROWS) throw new Error(`Too many operating-hours rows (max ${MAX_HOURS_ROWS})`);
  for (const row of v) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new Error('Each operating-hours row must be an object');
    }
    for (const key of Object.keys(row)) {
      if (!['days', 'open', 'close'].includes(key)) throw new Error('Unexpected field in operating hours');
      if (typeof row[key] !== 'string' || row[key].length > MAX_HOURS_FIELD) {
        throw new Error(`Operating-hours values must be text under ${MAX_HOURS_FIELD} characters`);
      }
    }
  }
  return true;
});

const prefsRule = body('notificationPrefs').optional({ nullable: true }).custom((v) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Notification preferences must be an object');
  if (Object.keys(v).length > MAX_PREF_KEYS) {
    throw new Error(`Too many notification preferences (max ${MAX_PREF_KEYS})`);
  }
  return true;
});

//   * "New bookings / Get notified when a flock books" — no notification of any
//     kind is ever addressed to a venue owner. Every pushAlways / pushIfOffline
//     / pushIfOfflineDebounced call in routes/, services/ and sockets/ targets a
//     flock member, a DM recipient, a flock creator or an admin. A flock naming
//     this venue shows up only when the owner pulls
//     GET /api/venue-dashboard/incoming-flocks.
//
// sanitizePrefs returns only the keys the request actually SENT, and the write
// used to be `notification_prefs = COALESCE($8, notification_prefs)`. COALESCE
// picks one side or the other, so `{"bookings": false}` replaced the whole
// column with `{"bookings": false}` and the owner's reviews and weekly settings
// were gone. Worse in kind: `{"junk": 1}` sanitizes to `{}`, which is not null,
// so it replaced the column with an empty object and silently cleared all three.
const PREF_KEYS = ['bookings', 'reviews', 'weekly', 'tables'];
function sanitizePrefs(prefs) {
  const out = {};
  for (const key of PREF_KEYS) {
    if (typeof prefs[key] === 'boolean') out[key] = prefs[key];
  }
  return out;
}

// photo_url is rendered as an <img src> in the dashboard. The rule that stood
// here accepted "an https link or an uploaded file" on the claim that "the
// only writer is our own upload endpoint, which returns a relative
// /uploads/... path" — and that stopped being true when the /uploads disk
// store and static mount were removed (routes/users.js an earlier change: Railway's
// filesystem is ephemeral; the uploader now stores moderated data: URLs in the
// database instead). With that writer gone, the https branch was the only live
// one, i.e. this route accepted ANY https host on the open internet for a
// value the dashboard renders as an image — a stored URL the app cannot vouch
// for, on the one venue field that claims to be "an uploaded file".
const PHOTO_URL_MESSAGE = 'Photo URL must be a venue photo served by this app (/api/venues/photo?...)';
const photoRule = scalarOnly(body('photoUrl').optional({ nullable: true }), 'photo URL').trim()
  .isLength({ max: MAX_PHOTO_URL }).withMessage('Photo URL is too long')
  .custom((v) => {
    if (v === '') return true;
    if (safeVenuePhotoUrl(v)) return true;
    throw new Error(PHOTO_URL_MESSAGE);
  });

//   * routes/venueDashboard.js fetchVenueBasics interpolates this exact column
//     into `https://places.googleapis.com/v1/places/${id}` with our
//     server-restricted API key attached. It has to encodeURIComponent() it —
//     and its own comment says why: "nothing on that write path constrains it
//     to utils/places.isPlaceIdShaped". This is that write path. The encoding
//     stays (defence in depth, and it also covers the rows written before
//     today), but the value is now sound before it is stored rather than only
//     at the one call site that remembered.
const placeIdRule = scalarOnly(body('googlePlaceId').optional({ nullable: true }), 'Google place id').trim()
  .isLength({ max: MAX_PLACE_ID }).withMessage('Google place id is too long').bail()
  .custom((v) => v === '' || isPlaceIdShaped(v)).withMessage('That is not a valid Google place id');

// Claim integrity One venue, one owner.
const CLAIMED_MSG = 'That business is already claimed by a verified owner. If it is yours, email social@flockcorp.com and we will sort it out.';

// A Roost plan is bought for one Google listing (services/venueBilling.js, ONE VENUE PER
// PLAN), and the grant is served only while the claim names it.
const ROOST_LISTING_MSG = 'Your Roost plan is for the Google listing your venue has now. Cancel it from Manage billing first, or write to social@flockcorp.com and we will move it to the new listing.';

async function claimedByAnother(placeId, userId) {
  if (!placeId) return false;
  const { rows } = await pool.query(
    'SELECT 1 FROM venue_profiles WHERE google_place_id = $1 AND verified = true AND user_id <> $2 LIMIT 1',
    [placeId, userId]
  );
  return rows.length > 0;
}

// Not a transaction, and that is a considered choice rather than an omission.
async function applyIntakeAndCorpus(userId, bodyIn, row, forceCorpus = false) {
  if (!row) return row;

  const params = [];
  const sets = buildIntakeSet(bodyIn, params);

  const placeId = row.google_place_id;
  const checkedAt = row.corpus_checked_at ? new Date(row.corpus_checked_at).getTime() : 0;
  const stale = !checkedAt || Number.isNaN(checkedAt) || Date.now() - checkedAt > CORPUS_TTL_MS;
  if (placeId && (forceCorpus || stale)) {
    const membership = await checkCorpusMembership(placeId);
    if (membership) {
      params.push(membership.status);
      sets.push(`corpus_status = $${params.length}`);
      params.push(membership.baselineRows);
      sets.push(`corpus_baseline_rows = $${params.length}`);
      sets.push('corpus_checked_at = NOW()');
    }
  }

  if (sets.length === 0) return row;

  params.push(userId);
  const { rows } = await pool.query(
    `UPDATE venue_profiles SET ${sets.join(', ')}, updated_at = NOW()
      WHERE user_id = $${params.length} RETURNING *`,
    params
  );
  return rows[0] || row;
}

// What every handler answers with.
function profileView(row) {
  if (!row) return row;
  return {
    ...row,
    corpus_summary: corpusSummary(row),
    has_model_backed_data: hasModelBackedData(row),
    // 'unverified' means the request button is the next step; 'pending' means a human has
    // it; 'verified' means done.
    verification_status: row.verified
      ? 'verified'
      : (row.verification_requested_at ? 'pending' : 'unverified'),
  };
}

const VERIFICATION_ALERT_FALLBACK = 'social@flockcorp.com';

function verificationAlertRecipient() {
  const configured = String(process.env.MODERATION_ALERT_EMAIL || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .find((addr) => emailService.isMailableAddress(addr));
  return configured || VERIFICATION_ALERT_FALLBACK;
}

//   2. EMAIL, which needs RESEND_API_KEY. Without it emailService logs a skip
//      and answers { skipped: true } rather than throwing.
async function notifyVerificationRequested(profile) {
  const name = String(profile.business_name || 'A venue').slice(0, 200);
  console.log(
    `[venue-verification] profile #${profile.id} (${name}) requested verification. `
    + `Place ${profile.google_place_id}, owner ${profile.owner_email}. `
    + 'Queue: GET /api/admin/venues/unverified. Decide: PUT /api/admin/venues/'
    + `${profile.id}/verify with googlePlaceId ${profile.google_place_id}.`
  );

  const esc = emailService.escapeHtml;
  const facts = [
    ['Business', name],
    ['Address on file', profile.location || 'not given'],
    ['Google place id', profile.google_place_id],
    ['Owner account', profile.owner_email],
    ['Profile id', String(profile.id)],
  ];
  const next = `Check that this account runs the listing, then decide it with PUT /api/admin/venues/${profile.id}/verify and the body {"verified": true, "googlePlaceId": ${JSON.stringify(profile.google_place_id ?? null)}}. If the claim has moved to another listing since this email, that decision is refused. The queue is GET /api/admin/venues/unverified, requested claims first.`;

  const result = await emailService.sendEmail({
    to: verificationAlertRecipient(),
    subject: `Venue verification requested: ${name}`,
    html: `<p>${esc(name)} asked to be verified on Flock.</p>`
      + `<ul>${facts.map(([k, v]) => `<li><strong>${esc(k)}:</strong> ${esc(String(v))}</li>`).join('')}</ul>`
      + `<p>${esc(next)}</p>`,
    text: `${name} asked to be verified on Flock.\n\n`
      + `${facts.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n${next}`,
  });
  if (!result.sent) {
    console.error(
      `[venue-verification] profile #${profile.id}: the operator email did not go out `
      + `(${result.error || result.reason || 'skipped'}). The log line above is the only `
      + 'record that this claim is waiting.'
    );
  }
}

// The three owner-typed intake strings, screened together. Returns true when a
// response has already been sent.
function screenIntakeText(req, res) {
  for (const field of INTAKE_TEXT_FIELDS) {
    if (req.body[field] && rejectIfProfane(res, req.body[field])) return true;
  }
  return false;
}

// POST /api/venue-profile — create venue profile (onboarding)
router.post('/', requireVerified, [
  freeText(body('businessName'), 'business name')
    .isLength({ min: 1 }).withMessage('Business name is required')
    .isLength({ max: MAX_BUSINESS_NAME }).withMessage('Business name is too long'),
  freeText(body('category').optional({ nullable: true }), 'category').isLength({ max: MAX_CATEGORY }).withMessage('Category is too long'),
  freeText(body('location').optional({ nullable: true }), 'location').isLength({ max: MAX_LOCATION }).withMessage('Location is too long'),
  freeText(body('description').optional({ nullable: true }), 'description').isLength({ max: MAX_DESCRIPTION }).withMessage('Description is too long'),
  goalsRule,
  placeIdRule,
  ...intakeRules,
  // tier and verified are intentionally NOT accepted here either — see the PUT.
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }
    if (screenIntakeText(req, res)) return;

    const { businessName, category, location, description, goals, googlePlaceId } = req.body;

    if (await claimedByAnother(googlePlaceId, req.user.id)) {
      return res.status(409).json({ error: CLAIMED_MSG });
    }

    // Upsert venue profile
    const result = await pool.query(
      `WITH before AS (
         SELECT vp.google_place_id FROM venue_profiles vp WHERE vp.user_id = $1
       ),
       saved AS (
       INSERT INTO venue_profiles (user_id, business_name, category, location, description, goals, google_place_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (user_id) DO UPDATE SET
         business_name = EXCLUDED.business_name,
         category = EXCLUDED.category,
         location = EXCLUDED.location,
         description = EXCLUDED.description,
         goals = EXCLUDED.goals,
         google_place_id = COALESCE(EXCLUDED.google_place_id, venue_profiles.google_place_id),
         -- Verification binds to the place: re-claiming with a different place
         -- id resets it (this reset existed only on the PUT path)
         verified = CASE WHEN EXCLUDED.google_place_id IS NOT NULL
                          AND EXCLUDED.google_place_id IS DISTINCT FROM venue_profiles.google_place_id
                         THEN false ELSE venue_profiles.verified END,
         -- A pending verification request binds to the place for the same
         -- reason: the owner asked us to confirm ownership of the OLD listing,
         -- and carrying the request onto a new claim would put an unexamined
         -- place at the front of the admin queue wearing an old timestamp.
         verification_requested_at = CASE WHEN EXCLUDED.google_place_id IS NOT NULL
                          AND EXCLUDED.google_place_id IS DISTINCT FROM venue_profiles.google_place_id
                         THEN NULL ELSE venue_profiles.verification_requested_at END,
         updated_at = NOW()
       -- A claim paying for Roost keeps its listing (ROOST_LISTING_MSG above):
       -- a refused re-claim updates nothing and returns no row. $8 is
       -- whether venue billing is on.
       WHERE NOT ($8::boolean
                  AND EXCLUDED.google_place_id IS NOT NULL
                  AND EXCLUDED.google_place_id IS DISTINCT FROM venue_profiles.google_place_id
                  AND EXISTS (SELECT 1 FROM venue_subscriptions vs
                               WHERE vs.user_id = venue_profiles.user_id
                                 AND vs.source = 'stripe'
                                 AND vs.status IN ('active', 'trialing', 'past_due')
                                 AND vs.expires_at > NOW()
                                 AND (vs.cancel_at IS NULL OR vs.current_period_end IS NULL OR vs.cancel_at > vs.current_period_end)
                                 AND COALESCE(vs.google_place_id, venue_profiles.google_place_id) IS NOT NULL
                                 AND COALESCE(vs.google_place_id, venue_profiles.google_place_id) IS DISTINCT FROM EXCLUDED.google_place_id))
       RETURNING *
       ),
       -- The claim's first listing, written onto its unbound Stripe plans
       -- (FIRST LISTING above). The same block as the update route's, and
       -- the two must not drift. A new profile has no row in before.
       first_listing AS (
         SELECT s.user_id, s.google_place_id FROM saved s
          WHERE s.google_place_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM before b WHERE b.google_place_id IS NOT NULL)
       ),
       bound_grant AS (
         UPDATE venue_subscriptions vs SET google_place_id = f.google_place_id, updated_at = NOW()
           FROM first_listing f
          WHERE vs.user_id = f.user_id AND vs.source = 'stripe' AND vs.google_place_id IS NULL
         RETURNING vs.user_id
       ),
       bound_plans AS (
         UPDATE venue_stripe_subscriptions vss SET google_place_id = f.google_place_id
           FROM first_listing f
          WHERE vss.user_id = f.user_id AND vss.google_place_id IS NULL
         RETURNING vss.stripe_subscription_id
       ),
       trial_listing AS (
         INSERT INTO roost_trial_listings (google_place_id)
         SELECT f.google_place_id FROM first_listing f
          WHERE EXISTS (SELECT 1 FROM bound_plans) OR EXISTS (SELECT 1 FROM bound_grant)
         ON CONFLICT (google_place_id) DO NOTHING
       )
       SELECT * FROM saved`,
      [req.user.id, businessName, category || null, location || null, description || null, goals || [], googlePlaceId || null,
       venueBillingEnabled()]
    );
    // Only the refusal above returns no row: the INSERT path always writes one.
    if (result.rows.length === 0) {
      return res.status(409).json({ error: ROOST_LISTING_MSG, code: 'ROOST_ON_LISTING' });
    }

    // forceCorpus: a claim is the moment the place id is captured, so whatever
    // answer an earlier claim left behind is about a different venue.
    const saved = await applyIntakeAndCorpus(req.user.id, req.body, result.rows[0], true);

    // What the role still is NOT: proof of ownership.
    if (saved?.google_place_id) {
      await pool.query(
        "UPDATE users SET role = $1 WHERE id = $2 AND role NOT IN ('admin', 'venue_owner')",
        ['venue_owner', req.user.id]
      );
    }

    // The role this account holds now.
    const role = saved?.google_place_id
      ? (req.user.role === 'admin' ? 'admin' : 'venue_owner')
      : (req.user.role || 'user');

    res.status(201).json({ ...profileView(saved), role });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: CLAIMED_MSG });
    console.error('Create venue profile error:', err);
    res.status(500).json({ error: 'Failed to create venue profile' });
  }
});

// GET /api/venue-profile — get current user's venue profile
// GET /api/venue-profile/claim?placeId=... — whether a verified owner already
// holds this place. Onboarding asks at step one, so an owner learns it while
// picking the place rather than after eleven more screens.
router.get('/claim', async (req, res) => {
  try {
    const placeId = typeof req.query.placeId === 'string' ? req.query.placeId : '';
    if (!isPlaceIdShaped(placeId)) return res.status(400).json({ error: 'Invalid venue id' });
    const taken = await claimedByAnother(placeId, req.user.id);
    res.json({ claimedByAnother: taken, message: taken ? CLAIMED_MSG : null });
  } catch (err) {
    console.error('Venue claim check error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM venue_profiles WHERE user_id = $1',
      [req.user.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'No venue profile found' });
    }

    // A READ that can WRITE, on purpose and only ever one column group.
    const saved = await applyIntakeAndCorpus(req.user.id, {}, result.rows[0], false);

    // A failed lookup is NOT a downgrade in the UI.
    let entitlement = null;
    try {
      entitlement = await getVenueEntitlement(req.user.id);
    } catch (err) {
      console.error('Venue entitlement read failed on profile GET:', err);
    }
    res.json({
      ...profileView(saved),
      // This is what lets it say the true thing instead.
      billing_enabled: venueBillingEnabled(),
      // Off, the Monday email never sends, so the switch that promises it
      // stays off the screen.
      digest_enabled: digestEnabled(),
      ...(entitlement ? {
        tier: entitlement.tier,
        tier_expires_at: entitlement.expiresAt,
        tier_source: entitlement.source,
        tier_reason: entitlement.reason,
        // The plan's state and Stripe's dates, so the card can name the date it means:
        // the day a trial is charged, the day the plan renews, or the day a plan set to
        // end ends.
        tier_status: entitlement.status,
        tier_trial_end: entitlement.trialEnd,
        tier_current_period_end: entitlement.currentPeriodEnd,
        tier_cancel_at: entitlement.cancelAt,
        tier_notice_window: entitlement.inNoticeWindow === true,
        tier_notice_until: entitlement.noticeUntil || null,
      } : {
        // The lookup failed, and "not a downgrade" has to hold HERE too.
        tier: venueBillingEnabled() ? undefined : 'pro',
      }),
    });
  } catch (err) {
    console.error('Get venue profile error:', err);
    res.status(500).json({ error: 'Failed to get venue profile' });
  }
});

// POST /api/venue-profile/request-verification — the owner's half of the
// verification path.
//
// the admin half has existed since migration 020 (routes/admin.js lists
// unverified claims and flips `verified` with an audit row), but the queue was
// just "every unverified profile, newest first", so an owner could not ask and
// an admin could not tell who was waiting. This sets
// venue_profiles.verification_requested_at (migration 047); the admin queue
// orders requested claims first, oldest request first, and the admin decision
// clears it in either direction.
router.post('/request-verification', requireVerified, async (req, res) => {
  try {
    const { rows } = await pool.query(
      // business_name / location / the owner's address are here for the operator
      // notification at the bottom of this handler, not for the response.
      `SELECT p.id, p.google_place_id, p.verified, p.verification_requested_at,
              p.business_name, p.location, u.email AS owner_email
         FROM venue_profiles p
         JOIN users u ON u.id = p.user_id
        WHERE p.user_id = $1`,
      [req.user.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'No venue profile found' });
    const profile = rows[0];

    if (profile.verified) {
      // Not an error: the state the button exists to reach is already true.
      return res.json({
        verification_status: 'verified',
        verification_requested_at: null,
        message: 'This venue is already verified.',
      });
    }
    if (!profile.google_place_id) {
      // A claim on nothing cannot be checked against anything. Same next step
      // the advisor and dashboard name for the same condition.
      return res.status(400).json({ error: 'No Google listing is linked to this venue yet. Verification confirms you own a specific listed place, so that comes first. Write to social@flockcorp.com to link one.' });
    }
    if (await claimedByAnother(profile.google_place_id, req.user.id)) {
      return res.status(409).json({ error: CLAIMED_MSG });
    }

    // The guard is the UPDATE's own WHERE clause instead.
    const claimed = await pool.query(
      `UPDATE venue_profiles
          SET verification_requested_at = NOW(),
              updated_at = NOW()
        WHERE user_id = $1 AND verification_requested_at IS NULL
        RETURNING verification_requested_at`,
      [req.user.id]
    );
    const already = claimed.rows.length === 0;
    let requestedAt = already ? null : claimed.rows[0].verification_requested_at;
    if (already) {
      // The answer has to carry the ORIGINAL timestamp: the copy below says the request
      // is already in, and a null beside that sentence reads as a request that is not.
      const existing = await pool.query(
        'SELECT verification_requested_at FROM venue_profiles WHERE user_id = $1',
        [req.user.id]
      );
      if (existing.rows.length === 0) return res.status(404).json({ error: 'No venue profile found' });
      requestedAt = existing.rows[0].verification_requested_at;
    }

    res.json({
      verification_status: 'pending',
      verification_requested_at: requestedAt,
      message: already
        ? 'Your request is already in. We confirm ownership by hand, and verified features turn on once that clears.'
        : 'Request received. We confirm ownership by hand, and verified features turn on once that clears.',
    });

    // The owner is answered "we confirm ownership by hand".
    if (!already) {
      notifyVerificationRequested(profile).catch((err) => {
        console.error('[venue-verification] operator notification failed:', err.message);
      });
    }
  } catch (err) {
    console.error('Request venue verification error:', err);
    // Same guard, same reason, as the post-response push work in
    // routes/flocks.js and routes/users.js.
    if (!res.headersSent) res.status(500).json({ error: 'Failed to request verification' });
  }
});

// PUT /api/venue-profile — update venue profile (all settings)
router.put('/', [
  // Same shape rule as the create route — the two must not drift.
  freeText(body('businessName').optional({ nullable: true }), 'business name').isLength({ max: MAX_BUSINESS_NAME }).withMessage('Business name is too long'),
  freeText(body('category').optional({ nullable: true }), 'category').isLength({ max: MAX_CATEGORY }).withMessage('Category is too long'),
  freeText(body('location').optional({ nullable: true }), 'location').isLength({ max: MAX_LOCATION }).withMessage('Location is too long'),
  freeText(body('description').optional({ nullable: true }), 'description').isLength({ max: MAX_DESCRIPTION }).withMessage('Description is too long'),
  goalsRule,
  scalarOnly(body('phone').optional({ nullable: true }), 'phone number').trim().isLength({ max: 50 }).withMessage('Phone number is too long'),
  hoursRule,
  prefsRule,
  placeIdRule,
  // The same intake chain as the create route, which is the whole reason it is a shared
  // array and not two copies.
  ...intakeRules,
  // `verified` is admin-only for the same reason: it is what unlocks speaking publicly as
  // the business.
  photoRule,
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }
    if (screenIntakeText(req, res)) return;

    const { businessName, category, location, description, goals, phone, operatingHours, notificationPrefs, googlePlaceId, photoUrl } = req.body;

    if (await claimedByAnother(googlePlaceId, req.user.id)) {
      return res.status(409).json({ error: CLAIMED_MSG });
    }

    const result = await pool.query(
      `WITH before AS (
        SELECT vp.google_place_id FROM venue_profiles vp WHERE vp.user_id = $11
      ),
      saved AS (
      UPDATE venue_profiles SET
        business_name = COALESCE($1, business_name),
        category = COALESCE($2, category),
        location = COALESCE($3, location),
        description = COALESCE($4, description),
        goals = COALESCE($5, goals),
        -- An EMPTY phone ($12) clears it. Venue Information is the only
        -- screen that sends a phone it lets the owner edit, and an emptied
        -- field went through COALESCE, saved, and kept the old number (venue
        -- audit 2026-10-03). An absent or null phone still leaves it alone.
        phone = CASE WHEN $12::boolean THEN NULL ELSE COALESCE($6, phone) END,
        operating_hours = COALESCE($7, operating_hours),
        -- Merge, do not replace. jsonb_typeof rather than a bare COALESCE on
        -- the left: concatenating an object with a jsonb scalar raises
        -- "invalid concatenation of jsonb objects", so a row that somehow
        -- holds anything but an object would turn every save into a 500
        -- instead of being overwritten by the first one. NULL and a drifted
        -- value both read as "start from empty".
        -- (NO BACKTICKS IN HERE. This is inside a template literal, so one
        -- ends the string, and the rest of the statement silently becomes a
        -- second literal joined with ||. The query still parses as JavaScript
        -- and reaches Postgres truncated at that point.)
        notification_prefs = CASE WHEN $8::jsonb IS NULL THEN notification_prefs
                                  ELSE (CASE WHEN jsonb_typeof(notification_prefs) = 'object'
                                             THEN notification_prefs ELSE '{}'::jsonb END) || $8::jsonb END,
        google_place_id = COALESCE($9, google_place_id),
        -- Verification binds to the PLACE, not the profile row: changing the
        -- place id resets verified so a verified owner can't pivot their badge
        -- onto a business they don't own (audit 2026-08-12). CASE evaluates
        -- against the OLD row, so this compares new id vs current id.
        verified = CASE WHEN $9 IS NOT NULL AND $9 IS DISTINCT FROM google_place_id
                        THEN false ELSE verified END,
        -- The pending request resets with it: it was a request about the old
        -- place. Same trigger, same reasoning as the POST path's reset.
        verification_requested_at = CASE WHEN $9 IS NOT NULL AND $9 IS DISTINCT FROM google_place_id
                        THEN NULL ELSE verification_requested_at END,
        photo_url = COALESCE($10, photo_url),
        updated_at = NOW()
      WHERE user_id = $11
        -- A claim paying for Roost keeps its listing (ROOST_LISTING_MSG
        -- above). Decided here, against the row being written, so a plan
        -- that starts while this waits is still seen. Cast here because
        -- Postgres reads the WHERE before the SET, and a bare IS NOT NULL
        -- gives a parameter no type. $13 is whether venue billing is on.
        AND NOT ($13::boolean
                 AND $9::varchar IS NOT NULL AND $9::varchar IS DISTINCT FROM google_place_id
                 AND EXISTS (SELECT 1 FROM venue_subscriptions vs
                              WHERE vs.user_id = venue_profiles.user_id
                                AND vs.source = 'stripe'
                                AND vs.status IN ('active', 'trialing', 'past_due')
                                AND vs.expires_at > NOW()
                                AND (vs.cancel_at IS NULL OR vs.current_period_end IS NULL OR vs.cancel_at > vs.current_period_end)
                                AND COALESCE(vs.google_place_id, venue_profiles.google_place_id) IS NOT NULL
                                AND COALESCE(vs.google_place_id, venue_profiles.google_place_id) IS DISTINCT FROM $9::varchar))
      RETURNING *
      ),
      -- The claim's first listing, written onto its unbound Stripe plans
      -- (FIRST LISTING above). The same block as the create route's, and the
      -- two must not drift.
      first_listing AS (
        SELECT s.user_id, s.google_place_id FROM saved s
         WHERE s.google_place_id IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM before b WHERE b.google_place_id IS NOT NULL)
      ),
      bound_grant AS (
        UPDATE venue_subscriptions vs SET google_place_id = f.google_place_id, updated_at = NOW()
          FROM first_listing f
         WHERE vs.user_id = f.user_id AND vs.source = 'stripe' AND vs.google_place_id IS NULL
        RETURNING vs.user_id
      ),
      bound_plans AS (
        UPDATE venue_stripe_subscriptions vss SET google_place_id = f.google_place_id
          FROM first_listing f
         WHERE vss.user_id = f.user_id AND vss.google_place_id IS NULL
        RETURNING vss.stripe_subscription_id
      ),
      trial_listing AS (
        INSERT INTO roost_trial_listings (google_place_id)
        SELECT f.google_place_id FROM first_listing f
         WHERE EXISTS (SELECT 1 FROM bound_plans) OR EXISTS (SELECT 1 FROM bound_grant)
        ON CONFLICT (google_place_id) DO NOTHING
      )
      SELECT * FROM saved`,
      [businessName || null, category || null, location || null, description || null, goals || null,
       phone || null, operatingHours ? JSON.stringify(operatingHours) : null,
       notificationPrefs ? JSON.stringify(sanitizePrefs(notificationPrefs)) : null, googlePlaceId || null,
       // Stored NORMALIZED: safeVenuePhotoUrl re-anchors an absolute spelling of our
       // proxy path to the relative form, the same value the DM-pin and venue-card paths
       // store.
       photoUrl ? safeVenuePhotoUrl(photoUrl) : null,
       req.user.id,
       phone === '',
       venueBillingEnabled()]
    );

    if (result.rows.length === 0) {
      // Nothing was written, which is "no profile" or, only when this request
      // named a listing, the refusal above. A re-read tells them apart.
      if (googlePlaceId) {
        const exists = await pool.query('SELECT 1 FROM venue_profiles WHERE user_id = $1', [req.user.id]);
        if (exists.rows.length > 0) return res.status(409).json({ error: ROOST_LISTING_MSG, code: 'ROOST_ON_LISTING' });
      }
      return res.status(404).json({ error: 'No venue profile found' });
    }

    const saved = await applyIntakeAndCorpus(req.user.id, req.body, result.rows[0], !!googlePlaceId);
    res.json(profileView(saved));
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: CLAIMED_MSG });
    console.error('Update venue profile error:', err);
    res.status(500).json({ error: 'Failed to update venue profile' });
  }
});

module.exports = router;
