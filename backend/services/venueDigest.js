// The Monday email a venue owner gets: the dashboard's advisor cards, on the venue's clock.
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const pool = require('../config/database');
const { boolFlag } = require('./entitlements');
const { venueBillingEnabled, resolveGrantedTier, noticeWindowOpen, ROOST_PRICED_FROM } = require('./venueEntitlements');
const { sendEmail, baseApiUrl, isMailableAddress, maskAddress } = require('./emailService');
const { renderDigestHtml, renderDigestText, digestSubject } = require('../templates/venueDigestEmail');

const OPT_OUT_PURPOSE = 'venue_digest_optout';
// America/New_York. One definition: Roost reads the days of a venue outside
// the corpus in the same zone (services/advisorFacts.js venueTimeZone).
const { DEFAULT_VENUE_TIMEZONE: FALLBACK_TIMEZONE } = require('../utils/venueZone');
const SEND_HOUR_FIRST = 7;   // venue-local, inclusive
const SEND_HOUR_LAST = 11;   // venue-local, inclusive
const MARKER_RETENTION_DAYS = 90;

function digestEnabled() {
  return boolFlag('DIGEST_ENABLED');
}

// Intl handles the IANA zone math; a junk zone string from the corpus falls back rather
// than throwing a whole sweep away.
function localParts(now, timeZone) {
  let zone = typeof timeZone === 'string' && timeZone.trim() ? timeZone.trim() : FALLBACK_TIMEZONE;
  let dtf;
  try {
    dtf = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hour12: false,
      weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit',
    });
  } catch (err) {
    zone = FALLBACK_TIMEZONE;
    dtf = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hour12: false,
      weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit',
    });
  }
  const parts = {};
  for (const p of dtf.formatToParts(now)) parts[p.type] = p.value;
  return {
    weekday: parts.weekday,
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24, // "24" is midnight in some ICU builds
  };
}

function isMondayMorning(parts) {
  return parts.weekday === 'Mon' && parts.hour >= SEND_HOUR_FIRST && parts.hour <= SEND_HOUR_LAST;
}

// The local Monday as 'YYYY-MM-DD', the dedupe key.
function isoDate(y, m, d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${y}-${p(m)}-${p(d)}`;
}

// "Aug 11 to Aug 17": the week being recapped, i.e. last Monday through last Sunday in
// the venue's calendar.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function lastWeekLabel(parts) {
  const monday = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  const from = new Date(monday.getTime() - 7 * 24 * 3600 * 1000);
  const to = new Date(monday.getTime() - 1 * 24 * 3600 * 1000);
  return `${MONTHS[from.getUTCMonth()]} ${from.getUTCDate()} to ${MONTHS[to.getUTCMonth()]} ${to.getUTCDate()}`;
}

// `algorithms` is pinned for the reason routes/users.js:428 already writes
// down: an undefined `algorithms` makes jsonwebtoken infer the accepted set
// from the key instead of pinning it. This was the one jwt.verify in the
// backend without it.
const OPT_OUT_ALGORITHMS = ['HS256'];
const OPT_OUT_KEY_LABEL = `flock:${OPT_OUT_PURPOSE}:v1`;

function optOutKey() {
  const secret = process.env.JWT_SECRET;
  if (!secret) return null;
  return crypto.createHmac('sha256', String(secret)).update(OPT_OUT_KEY_LABEL).digest();
}

function optOutToken(venueProfileId) {
  return jwt.sign({ vp: venueProfileId, purpose: OPT_OUT_PURPOSE }, optOutKey(), {
    algorithm: OPT_OUT_ALGORITHMS[0],
    expiresIn: '180d',
  });
}

function optOutUrl(venueProfileId) {
  return `${baseApiUrl()}/api/venue-digest/opt-out?token=${encodeURIComponent(optOutToken(venueProfileId))}`;
}

// The verifier both verbs share. Returns the payload or null; never throws.
function verifyOptOutToken(token) {
  const key = optOutKey();
  if (!key) return null;
  let payload;
  try {
    payload = jwt.verify(token, key, { algorithms: OPT_OUT_ALGORITHMS });
  } catch (err) {
    return null;
  }
  if (payload.purpose !== OPT_OUT_PURPOSE || !Number.isInteger(payload.vp)) return null;
  return payload;
}

// A GET that unsubscribed on arrival would therefore unsubscribe venues who never
// clicked, and the owner's only evidence would be a switch that turned itself off.
async function readOptOutState(token) {
  const payload = verifyOptOutToken(token);
  if (!payload) return { ok: false, error: 'invalid or expired link' };
  try {
    const r = await pool.query(
      'SELECT notification_prefs FROM venue_profiles WHERE id = $1',
      [payload.vp]
    );
    if (r.rowCount === 0) return { ok: false, error: 'invalid or expired link' };
    const prefs = r.rows[0].notification_prefs;
    // Same reading the sweep does: a legacy non-object value is "off".
    const weekly = prefs && typeof prefs === 'object' && !Array.isArray(prefs) && prefs.weekly === true;
    return { ok: true, alreadyOff: !weekly };
  } catch (err) {
    console.error('[venueDigest] opt-out read failed:', err.message);
    return { ok: false, error: 'server error' };
  }
}

// Reached only from POST (the page's button, or a mail client doing RFC 8058 one-click),
// never from the emailed GET.
async function applyOptOut(token) {
  const payload = verifyOptOutToken(token);
  if (!payload) return { ok: false, error: 'invalid or expired link' };
  try {
    // Same guarded jsonb merge routes/venueProfile.js uses: a legacy
    // non-object value is replaced, an object is merged, and only the weekly
    // key moves.
    const r = await pool.query(
      `UPDATE venue_profiles
          SET notification_prefs = (CASE WHEN jsonb_typeof(notification_prefs) = 'object'
                                         THEN notification_prefs ELSE '{}'::jsonb END)
                                   || '{"weekly": false}'::jsonb,
              updated_at = NOW()
        WHERE id = $1`,
      [payload.vp]
    );
    if (r.rowCount === 0) return { ok: false, error: 'invalid or expired link' };
    return { ok: true };
  } catch (err) {
    console.error('[venueDigest] opt-out update failed:', err.message);
    return { ok: false, error: 'server error' };
  }
}

// Mirrors requireVenueTier's pilot posture: billing off means every claimed venue acts
// Roost; billing on means the grant decides.
function effectiveTier(rowTier) {
  if (!venueBillingEnabled()) return 'pro';
  return rowTier === 'pro' || rowTier === 'premium' ? 'pro' : 'free';
}

// Card composition. The fact engine (services/advisorFacts.js) is the ONLY
// place a fact is computed; this assembles its four builders into the same
// {id, title, facts, status} cards GET /api/venue/advisor/cards serves
// (routes/advisor.js, pinned by __tests__/advisorCards.test.js), except that
// the digest builds only the cards the plan receives: no 'locked' upsell
// rows exist in an email, so below-plan cards are simply never computed.
const DIGEST_CARDS = [
  { id: 'last_night_verdict', title: 'Yesterday, against your own numbers', tier: 'pro' },
  { id: 'week_ahead', title: 'Week ahead', tier: 'pro' },
  { id: 'around_you', title: 'Around you this week', tier: 'pro' },
  { id: 'listing_read_back', title: 'Your listing, read back', tier: 'pro' },
  { id: 'readings_vs_estimates', title: 'What you said vs what we estimated', tier: 'pro' },
  // Venue wide figures only, never a table number and never a person
  // (services/tableInsights.js buildDigestTableFacts).
  { id: 'your_tables', title: 'Your tables', tier: 'pro' },
];

// The table section's builder, required lazily for the same reason as the
// verdict's: a build without it loses one section, not the digest.
function tableFactsBuilder() {
  try {
    // eslint-disable-next-line global-require
    return require('./tableInsights').buildDigestTableFacts;
  } catch (err) {
    console.warn('[VenueDigest] table section unavailable:', err.message);
    return null;
  }
}

// Required lazily for the same reason the fact engine is: a build without it
// loses one card, not the whole digest.
function lastNightVerdictBuilder() {
  try {
    // eslint-disable-next-line global-require
    return require('./lastNightVerdict').buildLastDayVerdict;
  } catch (err) {
    console.warn('[VenueDigest] last day verdict unavailable:', err.message);
    return null;
  }
}

// Required lazily, like the two builders above: a build without the money
// move loses one section, not the email.
function buildMoneyMoveCard(advisorFacts, weekFacts, ctx) {
  try {
    // eslint-disable-next-line global-require
    const advisorMoneyMove = require('./advisorMoneyMove');
    // eslint-disable-next-line global-require
    const { renderTemplate } = require('./advisorPhrasing');
    return advisorMoneyMove.digestCard({
      weekFacts,
      ctx,
      isRefusal: advisorFacts.isRefusal,
      renderLead: (block) => String(renderTemplate(block).text || '').split('\n')[0] || null,
    });
  } catch (err) {
    console.warn('[VenueDigest] money move section skipped:', err.message);
    return null;
  }
}

// the money-move chip (routes/advisor.js weekFor) and Roost's own Week ahead
// card (GET /api/venue/advisor/cards). Where the corpus gate is the reason,
// the email reads the same card the same way: advisorFacts.buildWeekProjection,
// which is the card's own function (routes/venueDashboard.js
// venueIntelligence) and, within the hour, the dashboard's own cache entry. A
// cold card costs one Places lookup, charged to the owner's Places budget
// exactly as the dashboard's is, and it is read once per venue per sweep,
// here, for both sections. The listing lines keep the venue's own week, as
// Roost's listing card does.
async function shownWeekFor(advisorFacts, ctx, weekFacts, { userId }) {
  if (typeof advisorFacts.corpusGate !== 'function' || typeof advisorFacts.buildWeekProjection !== 'function') return weekFacts;
  try {
    if (!advisorFacts.corpusGate(ctx.profile)) return weekFacts;
    const projected = await advisorFacts.buildWeekProjection(ctx, { userId });
    return Array.isArray(projected) && projected.length ? projected : weekFacts;
  } catch (err) {
    console.warn('[VenueDigest] the Week Ahead card could not be read:', err.message);
    return weekFacts;
  }
}

async function buildDigestCards(advisorFacts, { userId, tier, now }) {
  const ctx = await advisorFacts.getVenueContext(userId);
  if (!ctx || !ctx.profile || !ctx.profile.google_place_id || !ctx.profile.verified) return null;
  const opts = { now, userId };
  const finished = (def, facts) => ({
    id: def.id,
    title: def.title,
    facts,
    status: facts.some((f) => !advisorFacts.isRefusal(f)) ? 'ok' : 'refused',
  });

  const [verdictDef, weekDef, aroundDef, listingDef, readingsDef] = DIGEST_CARDS;
  const cards = [];
  // Free venues get no cards at all: no card is free, and an email carries no
  // locked rows.
  if (tier !== 'pro') return cards;
  // The verdict leads the email. It reads no forecast and no corpus, so it
  // is built first and cannot be delayed by anything the model does.
  const buildVerdict = lastNightVerdictBuilder();
  if (buildVerdict) cards.push(finished(verdictDef, await buildVerdict(ctx, opts)));
  // Then card 1, before card 3, because card 3's arithmetic reads its peak
  // facts, the same ordering the route uses.
  const weekFacts = await advisorFacts.buildWeekAhead(ctx, opts);
  const shownWeek = await shownWeekFor(advisorFacts, ctx, weekFacts, opts);
  // The same sentences the chat's first chip answers with (services/advisorMoneyMove.js),
  // from the same week the chip reads.
  const moneyCard = buildMoneyMoveCard(advisorFacts, shownWeek, ctx);
  if (moneyCard) cards.push(moneyCard);
  cards.push(finished(weekDef, shownWeek));
  cards.push(finished(aroundDef, await advisorFacts.buildAroundYou(ctx, opts)));
  cards.push(finished(listingDef, await advisorFacts.buildListingReadBack(ctx, weekFacts, opts)));
  cards.push(finished(readingsDef, await advisorFacts.buildReadingsVsServed(ctx, opts)));
  // The table section, only when the week had seatings. A failed read drops
  // the section and keeps the rest of the email.
  const buildTables = tableFactsBuilder();
  if (buildTables) {
    try {
      const tableFacts = await buildTables(ctx.profile.google_place_id, now);
      if (Array.isArray(tableFacts) && tableFacts.length) {
        cards.push(finished(DIGEST_CARDS.find((c) => c.id === 'your_tables'), tableFacts));
      }
    } catch (err) {
      console.warn('[VenueDigest] table section skipped:', err.message);
    }
  }
  return cards;
}

// Test seam: __tests__/venueDigest.test.js swaps the card loader so the sweep tests
// exercise gating and delivery without the fact engine's own queries.
let cardLoaderOverride = null;
function _setCardLoaderForTests(fn) { cardLoaderOverride = fn; }

function resolveCardLoader() {
  if (cardLoaderOverride) return cardLoaderOverride;
  const advisorFacts = require('./advisorFacts');
  if (typeof advisorFacts.getVenueContext !== 'function') {
    throw new Error('advisorFacts exports no getVenueContext');
  }
  return (args) => buildDigestCards(advisorFacts, args);
}

async function runVenueDigestSweep(now = new Date()) {
  const tally = { considered: 0, due: 0, alreadySent: 0, sent: 0, skipped: 0, failed: 0 };
  if (!digestEnabled()) return tally;

  let loadCards;
  try {
    loadCards = resolveCardLoader();
    if (typeof loadCards !== 'function') throw new Error('advisorFacts exports no card loader');
  } catch (err) {
    console.warn('[venueDigest] advisorFacts unavailable, digest sweep skipped:', err.message);
    return tally;
  }

  let rows;
  try {
    const r = await pool.query(
      `SELECT vp.id, vp.user_id, vp.business_name, vp.tier, vp.google_place_id,
              vp.notification_prefs,
              vs.tier AS grant_tier, vs.status AS grant_status, vs.expires_at,
              -- Which listing the grant is for, and which the claim names
              -- (migration 119): a grant for another venue is not this one's.
              vs.google_place_id AS grant_place_id, vp.google_place_id AS place_id,
              -- A Stripe grant is judged on the claim as it is now, the
              -- same as at the gate (venueEntitlements stripeGrantJudgedNow).
              vs.source AS grant_source, vp.verified,
              (vp.created_at IS NULL OR vp.created_at < $1::timestamptz) AS roost_legacy,
              vn.charge_not_before AS roost_notice_until,
              u.email, u.email_verified, u.is_banned,
              mv.timezone
         FROM venue_profiles vp
         JOIN users u ON u.id = vp.user_id
         LEFT JOIN venue_subscriptions vs ON vs.user_id = vp.user_id
         LEFT JOIN venue_roost_notices vn ON vn.user_id = vp.user_id
         LEFT JOIN ml_venues mv ON mv.google_place_id = vp.google_place_id
        WHERE vp.google_place_id IS NOT NULL
          AND u.email IS NOT NULL`,
      [ROOST_PRICED_FROM]
    );
    rows = r.rows;
  } catch (err) {
    console.error('[venueDigest] venue query failed:', err.message);
    return tally;
  }

  for (const row of rows) {
    tally.considered += 1;

    // Opt-in only. The dashboard switch writes this column; its default is
    // false, and a legacy non-object value reads as "off".
    const prefs = row.notification_prefs;
    const weekly = prefs && typeof prefs === 'object' && !Array.isArray(prefs) && prefs.weekly === true;
    if (!weekly) { tally.skipped += 1; continue; }

    if (row.is_banned === true || row.email_verified !== true || !isMailableAddress(row.email)) {
      tally.skipped += 1; continue;
    }

    // The GRANT decides, not the cached column.
    const tier = venueBillingEnabled() && noticeWindowOpen(row, now.getTime())
      ? 'pro'
      : effectiveTier(resolveGrantedTier(row, now.getTime()));
    if (tier === 'free') { tally.skipped += 1; continue; }

    const parts = localParts(now, row.timezone);
    if (!isMondayMorning(parts)) { tally.skipped += 1; continue; }
    const weekStart = isoDate(parts.year, parts.month, parts.day);
    tally.due += 1;

    try {
      // A card build is not cheap and it is not local.
      const already = await pool.query(
        'SELECT 1 FROM venue_digest_sends WHERE venue_profile_id = $1 AND week_start = $2',
        [row.id, weekStart]
      );
      if (already.rowCount > 0) { tally.alreadySent += 1; tally.skipped += 1; continue; }

      // Cards next: the loader is read-only, so an unverified or unlinked venue
      // (a null from it) is skipped without ever claiming a marker.
      const cards = await loadCards({ userId: row.user_id, tier, now });
      if (cards === null) { tally.skipped += 1; continue; }

      // Claim BEFORE the send. Losing the race means another instance owns
      // this venue's Monday.
      const claim = await pool.query(
        `INSERT INTO venue_digest_sends (venue_profile_id, week_start)
         VALUES ($1, $2) ON CONFLICT DO NOTHING`,
        [row.id, weekStart]
      );
      if (claim.rowCount === 0) { tally.skipped += 1; continue; }

      const renderInput = {
        businessName: row.business_name,
        cards: Array.isArray(cards) ? cards : [],
        tier,
        optOutUrl: optOutUrl(row.id),
        weekLabel: lastWeekLabel(parts),
      };

      const result = await sendEmail({
        to: row.email,
        // The digest is a recurring commercial mailing, not a transactional message, so a
        // recipient who unsubscribed anywhere is off it.
        category: 'marketing',
        subject: digestSubject(row.business_name, renderInput.weekLabel),
        html: renderDigestHtml(renderInput),
        // An HTML-only message scores worse with every major spam filter, and the venue
        // owners this goes to read it on whatever the bar office computer has.
        text: renderDigestText(renderInput),
        headers: {
          'List-Unsubscribe': `<${renderInput.optOutUrl}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
      });
      if (result.sent) {
        tally.sent += 1;
      } else if (result.skipped || result.refused) {
        // An ambiguous failure keeps its marker and this venue simply misses one Monday.
        await pool.query(
          'DELETE FROM venue_digest_sends WHERE venue_profile_id = $1 AND week_start = $2',
          [row.id, weekStart]
        );
        tally.failed += 1;
        console.warn('[venueDigest] send did not go out for', maskAddress(row.email), result.error || 'skipped', '(will retry this hour)');
      } else {
        tally.failed += 1;
        console.warn(
          '[venueDigest] send outcome is unknown for', maskAddress(row.email), result.error || 'no result',
          '- the marker is being kept, so this venue gets no digest this week rather than a possible duplicate.'
        );
      }
    } catch (err) {
      tally.failed += 1;
      console.error('[venueDigest] digest failed for venue_profile', row.id, err.message);
    }
  }

  // Prune old markers, best effort.
  try {
    await pool.query(
      `DELETE FROM venue_digest_sends WHERE sent_at < NOW() - INTERVAL '${MARKER_RETENTION_DAYS} days'`
    );
  } catch (err) {
    console.warn('[venueDigest] marker prune failed:', err.message);
  }

  if (tally.sent || tally.failed || tally.due) {
    console.log(
      `[venueDigest] sweep: ${tally.due} due, ${tally.alreadySent} already mailed, `
      + `${tally.sent} sent, ${tally.failed} failed, ${tally.skipped} skipped of ${tally.considered}`
    );
  }
  return tally;
}

module.exports = {
  runVenueDigestSweep,
  applyOptOut,
  readOptOutState,
  optOutToken,
  optOutUrl,
  digestEnabled,
  effectiveTier,
  localParts,
  isMondayMorning,
  lastWeekLabel,
  OPT_OUT_PURPOSE,
  buildDigestCards,
  DIGEST_CARDS,
  _setCardLoaderForTests,
};
