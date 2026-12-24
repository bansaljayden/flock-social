const express = require('express');
const { body } = require('express-validator');
const pool = require('../config/database');
const { authenticate, requireVerified } = require('../middleware/auth');
// freeText for prose, so it can never be markup. Ids and URLs keep the scalar guard, since
// stripping would corrupt them.
const { scalarOnly, freeText, rejectInvalid } = require('../validators/shape');
const { isPlaceIdShaped } = require('../utils/places');
// Only our own photo proxy.
const { safeVenuePhotoUrl } = require('../utils/venuePayload');
const {
  intakeRules, buildIntakeSet, INTAKE_TEXT_FIELDS,
} = require('../validators/venueIntake');
// After freeText, so markup cannot split a word past it.
const { rejectIfProfane } = require('../utils/moderation');
// The answer the gate enforces.
const { getVenueEntitlement, venueBillingEnabled } = require('../services/venueEntitlements');
// Whether the Monday digest sends at all (DIGEST_ENABLED).
const { digestEnabled } = require('../services/venueDigest');
// A request whose owner's confirmed address is on the listing's own website is decided at once.
const { autoVerifyClaim, notifyVerifiedAutomatically, notifyVerificationRequested } = require('../services/venueClaimDecision');
// Is the claimed place in the corpus the model runs on?
const {
  checkCorpusMembership, corpusSummary, hasModelBackedData, CORPUS_TTL_MS,
} = require('../services/venueCorpus');

const router = express.Router();
router.use(authenticate);

// No profanity check: these are business names and addresses, and the word list refuses real ones.
// Users see nothing until an admin verifies it.
const MAX_BUSINESS_NAME = 255;
const MAX_CATEGORY = 100;
const MAX_LOCATION = 255;
const MAX_DESCRIPTION = 2000;
const MAX_PLACE_ID = 255;
// The proxy path can be 1024 characters, and the dashboard puts the API origin in front.
const MAX_PHOTO_URL = 1200;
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

// JSONB rows of { days, open, close }, as many as the owner adds.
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

// Merged into the stored ones, so one key leaves the others alone.
const PREF_KEYS = ['bookings', 'reviews', 'weekly', 'tables'];
function sanitizePrefs(prefs) {
  const out = {};
  for (const key of PREF_KEYS) {
    if (typeof prefs[key] === 'boolean') out[key] = prefs[key];
  }
  return out;
}

// Shown as an image in the dashboard, so only our own photo proxy.
const PHOTO_URL_MESSAGE = 'Photo URL must be a venue photo served by this app (/api/venues/photo?...)';
const photoRule = scalarOnly(body('photoUrl').optional({ nullable: true }), 'photo URL').trim()
  .isLength({ max: MAX_PHOTO_URL }).withMessage('Photo URL is too long')
  .custom((v) => {
    if (v === '') return true;
    if (safeVenuePhotoUrl(v)) return true;
    throw new Error(PHOTO_URL_MESSAGE);
  });

// routes/venueDashboard.js puts this column into a URL with our key. It encodes it too, for older
// rows.
const placeIdRule = scalarOnly(body('googlePlaceId').optional({ nullable: true }), 'Google place id').trim()
  .isLength({ max: MAX_PLACE_ID }).withMessage('Google place id is too long').bail()
  .custom((v) => v === '' || isPlaceIdShaped(v)).withMessage('That is not a valid Google place id');

// Claim integrity One venue, one owner.
const CLAIMED_MSG = 'That business is already claimed by a verified owner. If it is yours, email social@flockcorp.com and we will sort it out.';

// A plan is bought for one listing and served only while the claim names it.
const ROOST_LISTING_MSG = 'Your Roost plan is for the Google listing your venue has now. Cancel it from Manage billing first, or write to social@flockcorp.com and we will move it to the new listing.';

async function claimedByAnother(placeId, userId) {
  if (!placeId) return false;
  const { rows } = await pool.query(
    'SELECT 1 FROM venue_profiles WHERE google_place_id = $1 AND verified = true AND user_id <> $2 LIMIT 1',
    [placeId, userId]
  );
  return rows.length > 0;
}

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

function profileView(row) {
  if (!row) return row;
  return {
    ...row,
    corpus_summary: corpusSummary(row),
    has_model_backed_data: hasModelBackedData(row),
    // 'unverified': ask next. 'pending': a person has it. 'verified': done.
    verification_status: row.verified
      ? 'verified'
      : (row.verification_requested_at ? 'pending' : 'unverified'),
  };
}

// True when a response has been sent.
function screenIntakeText(req, res) {
  for (const field of INTAKE_TEXT_FIELDS) {
    if (req.body[field] && rejectIfProfane(res, req.body[field])) return true;
  }
  return false;
}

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
    if (rejectInvalid(req, res)) return;
    if (screenIntakeText(req, res)) return;

    const { businessName, category, location, description, goals, googlePlaceId } = req.body;

    if (await claimedByAnother(googlePlaceId, req.user.id)) {
      return res.status(409).json({ error: CLAIMED_MSG });
    }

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
         -- A pending request was about the old listing, so it does not carry over to a new one.
         verification_requested_at = CASE WHEN EXCLUDED.google_place_id IS NOT NULL
                          AND EXCLUDED.google_place_id IS DISTINCT FROM venue_profiles.google_place_id
                         THEN NULL ELSE venue_profiles.verification_requested_at END,
         updated_at = NOW()
       -- A claim paying for Roost keeps its listing (ROOST_LISTING_MSG above): a refused re-claim
       -- updates nothing and returns no row. $8 is whether venue billing is on.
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
       -- The claim's first listing, written onto its unbound Stripe plans (FIRST LISTING above).
       -- The update route has the same block and the two must not drift. A new profile has no row
       -- in before.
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

    // An earlier claim's answer is about a different venue.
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

// GET /claim?placeId= says whether a verified owner already holds a place, so onboarding can say so
// at step one.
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

    let entitlement = null;
    try {
      entitlement = await getVenueEntitlement(req.user.id);
    } catch (err) {
      console.error('Venue entitlement read failed on profile GET:', err);
    }
    res.json({
      ...profileView(saved),
      billing_enabled: venueBillingEnabled(),
      // Off, no Monday email goes out, so its switch stays off the screen.
      digest_enabled: digestEnabled(),
      ...(entitlement ? {
        tier: entitlement.tier,
        tier_expires_at: entitlement.expiresAt,
        tier_source: entitlement.source,
        tier_reason: entitlement.reason,
        // With Stripe's dates, so the card can name the one it means.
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

// Sets verification_requested_at (migration 047), which puts the claim at the front of the admin
// queue.
router.post('/request-verification', requireVerified, async (req, res) => {
  try {
    const { rows } = await pool.query(
      // For the email to us at the bottom, and for the automatic check.
      `SELECT p.id, p.google_place_id, p.verified, p.verification_requested_at,
              p.business_name, p.location, u.email AS owner_email,
              u.email_verified AS owner_email_verified, u.is_banned AS owner_banned
         FROM venue_profiles p
         JOIN users u ON u.id = p.user_id
        WHERE p.user_id = $1`,
      [req.user.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'No venue profile found' });
    const profile = rows[0];

    // Not an error: the state the button exists to reach is already true.
    const alreadyVerified = {
      verification_status: 'verified',
      verification_requested_at: null,
      message: 'This venue is already verified.',
    };
    if (profile.verified) return res.json(alreadyVerified);
    if (!profile.google_place_id) {
      // Nothing to check a claim against.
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
        WHERE user_id = $1 AND verification_requested_at IS NULL AND verified = false
        RETURNING verification_requested_at`,
      [req.user.id]
    );
    const already = claimed.rows.length === 0;
    let requestedAt = already ? null : claimed.rows[0].verification_requested_at;
    if (already) {
      // The original time, because the words say the request is already in.
      const existing = await pool.query(
        'SELECT verified, verification_requested_at FROM venue_profiles WHERE user_id = $1',
        [req.user.id]
      );
      if (existing.rows.length === 0) return res.status(404).json({ error: 'No venue profile found' });
      // Verified since the read at the top, so nothing was written and nothing is left to check.
      if (existing.rows[0].verified) return res.json(alreadyVerified);
      requestedAt = existing.rows[0].verification_requested_at;
    }

    // Checked on every press. Anything short of a clean yes leaves it for a person.
    const auto = requestedAt != null ? await autoVerifyClaim(profile, req.user.id) : null;
    if (auto) {
      res.json({
        verification_status: 'verified',
        verification_requested_at: null,
        message: 'Your venue is verified.',
      });
      notifyVerifiedAutomatically(profile, auto);
      return;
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
    // This can run after the response, so a failure must not answer twice.
    if (!res.headersSent) res.status(500).json({ error: 'Failed to request verification' });
  }
});

router.put('/', [
  freeText(body('businessName').optional({ nullable: true }), 'business name').isLength({ max: MAX_BUSINESS_NAME }).withMessage('Business name is too long'),
  freeText(body('category').optional({ nullable: true }), 'category').isLength({ max: MAX_CATEGORY }).withMessage('Category is too long'),
  freeText(body('location').optional({ nullable: true }), 'location').isLength({ max: MAX_LOCATION }).withMessage('Location is too long'),
  freeText(body('description').optional({ nullable: true }), 'description').isLength({ max: MAX_DESCRIPTION }).withMessage('Description is too long'),
  goalsRule,
  scalarOnly(body('phone').optional({ nullable: true }), 'phone number').trim().isLength({ max: 50 }).withMessage('Phone number is too long'),
  hoursRule,
  prefsRule,
  placeIdRule,
  ...intakeRules,
  // `verified` is for an admin only: it unlocks speaking as the business.
  photoRule,
], async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;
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
        -- An EMPTY phone ($12) clears it. An absent or null phone leaves it alone.
        phone = CASE WHEN $12::boolean THEN NULL ELSE COALESCE($6, phone) END,
        operating_hours = COALESCE($7, operating_hours),
        -- Merged, not replaced. jsonb_typeof, because joining an object to a jsonb scalar raises an
        -- error, so a drifted value reads as "start from empty". No backticks in this comment: it
        -- is inside a template literal.
        notification_prefs = CASE WHEN $8::jsonb IS NULL THEN notification_prefs
                                  ELSE (CASE WHEN jsonb_typeof(notification_prefs) = 'object'
                                             THEN notification_prefs ELSE '{}'::jsonb END) || $8::jsonb END,
        google_place_id = COALESCE($9, google_place_id),
        -- Verification belongs to the PLACE: changing the place id resets it, so a verified owner
        -- cannot move the badge to a business they do not own. CASE reads the old row.
        verified = CASE WHEN $9 IS NOT NULL AND $9 IS DISTINCT FROM google_place_id
                        THEN false ELSE verified END,
        -- The pending request resets with it: it was a request about the old
        -- place. Same trigger, same reasoning as the POST path's reset.
        verification_requested_at = CASE WHEN $9 IS NOT NULL AND $9 IS DISTINCT FROM google_place_id
                        THEN NULL ELSE verification_requested_at END,
        photo_url = COALESCE($10, photo_url),
        updated_at = NOW()
      WHERE user_id = $11
        -- A claim paying for Roost keeps its listing (ROOST_LISTING_MSG above), decided against the
        -- row being written, so a plan that starts while this waits is still seen. The cast gives
        -- the parameter a type. $13 is whether venue billing is on.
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
      -- The claim's first listing, written onto its unbound Stripe plans (FIRST LISTING above). The
      -- create route has the same block and the two must not drift.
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
       // Stored in the relative form, as DM pins and venue cards are.
       photoUrl ? safeVenuePhotoUrl(photoUrl) : null,
       req.user.id,
       phone === '',
       venueBillingEnabled()]
    );

    if (result.rows.length === 0) {
      // No profile, or the refusal above. A re-read tells which.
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
