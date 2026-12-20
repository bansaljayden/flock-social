// Proactive Crowd Alerts Checks confirmed flocks with upcoming events and sends push
// notifications when venue is expected to get busy soon.

const pool = require('../config/database');
const { calculateCrowdScore, generateHourlyForecast, venueLocalNow, weekdayOffset } = require('./crowdEngine');
const { getWeather } = require('./weatherService');
const {
  pushAlways,
  isPushConfigured,
  wantsCrowdAlerts,
  sweepPushOutbox,
  sweepPushMaintenance,
} = require('./pushHelper');
// Each sweep reports to the stalled-job check (utils/serverFault.js).
const { recordJobRun } = require('../utils/serverFault');
// server.js runs checkCrowdAlerts on this interval.
const CROWD_ALERTS_INTERVAL_MS = 15 * 60 * 1000;

const ALERT_TYPE = 'crowd';

// The most flocks one sweep will process.
const MAX_FLOCKS_PER_SWEEP = 500;

// This is how the sweep gets a venue offset: unlike routes/crowd.js it has no Google
// place fetch, but ml_venues stores each venue's IANA timezone (000_bootstrap).
function offsetMinutesForZone(timeZone, at) {
  if (!timeZone || typeof timeZone !== 'string') return null;
  try {
    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    const parts = dtf.formatToParts(at);
    const f = {};
    for (const p of parts) f[p.type] = p.value;
    const asUTC = Date.UTC(+f.year, +f.month - 1, +f.day, +f.hour, +f.minute, +f.second);
    if (Number.isNaN(asUTC)) return null;
    return Math.round((asUTC - at.getTime()) / 60000);
  } catch {
    return null; // invalid IANA name
  }
}

// Build a Date whose server-local getDay()/getHours() equal the venue's wall clock at
// `instant`, using the venue offset.
function venueWallClock(instant, utcOffsetMinutes, timeZone) {
  const clock = venueLocalNow(utcOffsetMinutes, instant, timeZone);
  if (!clock) return { time: instant, hour: instant.getHours(), local: false };
  const t = new Date(instant);
  t.setDate(t.getDate() + weekdayOffset(t.getDay(), clock.day));
  t.setHours(clock.hour, 0, 0, 0);
  return { time: t, hour: clock.hour, local: true };
}

// The marker is now a row in crowd_alert_sends (migration 007) claimed with INSERT ...
async function claimAlert(flockId) {
  const { rowCount } = await pool.query(
    `INSERT INTO crowd_alert_sends (flock_id, alert_type)
     VALUES ($1, $2)
     ON CONFLICT (flock_id, alert_type) DO NOTHING`,
    [flockId, ALERT_TYPE]
  );
  return rowCount === 1;
}

async function releaseAlert(flockId) {
  await pool
    .query('DELETE FROM crowd_alert_sends WHERE flock_id = $1 AND alert_type = $2', [flockId, ALERT_TYPE])
    .catch(() => {});
}

// Is there anything real behind the claim?
function hasEnoughData({ known, reviews }) {
  return Boolean(known) && Number(reviews) > 0;
}

// One constant, read by both the decision and the copy, so the gate that lets
// an alert out can never disagree with the sentence it produces.
const PEAK_SCORE = 75;

//     It never names Flock Pro, an upgrade, a price, an offer, or anything
//     else with a seller behind it.

// The forecast's first entry is the hour already in progress.
function pickPeak(forecast) {
  const upcoming = (forecast || []).slice(1);
  if (!upcoming.length) return null;
  return upcoming.reduce((max, h) => (h.score > max.score ? h : max), upcoming[0]);
}

// Pure so the sentences can be tested without a database.
function buildAlertMessage({ venueName, currentScore, eventScore, peak }) {
  const name = venueName || 'Your venue';
  // The RAW band, lower-cased, with the hedge carried by the sentence around it.
  const soon = String(eventScore.label || '').toLowerCase();
  const now = String(currentScore.label || '').toLowerCase();
  const gettingBusier = eventScore.score > currentScore.score + 15;
  const peakSoon = Boolean(peak) && peak.score >= PEAK_SCORE;

  if (eventScore.score >= 85) {
    return {
      title: `${name} is usually packed then`,
      body: `Places like it are usually ${soon} around your flock time. Worth heading out early.`,
    };
  }
  if (gettingBusier) {
    return {
      title: `${name} usually fills up before then`,
      body: soon === now
        ? `Typically ${now} now and busier by your flock time. Going early beats the rush.`
        : `Typically ${now} now and ${soon} by your flock time. Going early beats the rush.`,
    };
  }
  if (peakSoon) {
    return {
      title: `${name} usually peaks soon`,
      body: `The busiest stretch usually starts around ${peak.hour}. Head out now for a better spot.`,
    };
  }
  return {
    title: `Heads up about ${name}`,
    body: `Places like it are usually ${soon} at your flock time.`,
  };
}

async function checkCrowdAlerts() {
  if (!isPushConfigured()) return;

  try {
    // Keep the marker table proportional to live flocks. Markers only need to
    // outlive the 3-hour pre-event window they guard.
    await pool
      .query("DELETE FROM crowd_alert_sends WHERE sent_at < NOW() - INTERVAL '7 days'")
      .catch((e) => console.warn('[CrowdAlerts] marker sweep failed:', e.message));

    // The push outbox rides this schedule rather than adding a second one to server.js.
    await sweepPushOutbox().catch((e) => console.warn('[CrowdAlerts] push outbox sweep failed:', e.message));
    // Rate-limited to once an hour inside pushHelper. Ages out device tokens
    // FCM has already expired, and trims the delivery ledger to 30 days.
    await sweepPushMaintenance().catch((e) => console.warn('[CrowdAlerts] push maintenance failed:', e.message));

    // Find confirmed flocks with event_time in the next 3 hours that have a venue set,
    // are not already alerted, and are the soonest ones outstanding.
    const { rows: flocks } = await pool.query(`
      SELECT f.id, f.name, f.venue_id, f.venue_name, f.venue_latitude, f.venue_longitude, f.event_time
      FROM flocks f
      WHERE f.status = 'confirmed'
        AND f.venue_id IS NOT NULL
        AND f.event_time > (NOW() AT TIME ZONE 'UTC')
        AND f.event_time < (NOW() AT TIME ZONE 'UTC') + INTERVAL '3 hours'
        AND NOT EXISTS (
          SELECT 1 FROM crowd_alert_sends s
           WHERE s.flock_id = f.id AND s.alert_type = $1
        )
      ORDER BY f.event_time
      LIMIT $2
    `, [ALERT_TYPE, MAX_FLOCKS_PER_SWEEP]);

    for (const flock of flocks) {
      await processFlockAlert(flock);
    }
    recordJobRun('crowdAlerts', true, null, CROWD_ALERTS_INTERVAL_MS);
  } catch (err) {
    console.error('[CrowdAlerts] Error checking alerts:', err.message);
    recordJobRun('crowdAlerts', false, err, CROWD_ALERTS_INTERVAL_MS);
  }
}

async function processFlockAlert(flock) {
  try {
    // The authoritative claim happens below, right before the pushes go out.
    const already = await pool.query(
      'SELECT 1 FROM crowd_alert_sends WHERE flock_id = $1 AND alert_type = $2',
      [flock.id, ALERT_TYPE]
    );
    if (already.rowCount > 0) return;

    // Build venue object for crowd engine
    const venue = {
      place_id: flock.venue_id,
      name: flock.venue_name,
      types: [],
      user_ratings_total: 0,
      rating: 0,
    };

    // Try to get venue details from DB if we have them.
    const { rows: venueRows } = await pool.query(
      `SELECT google_types, review_count, rating, price_level, timezone
       FROM ml_venues WHERE google_place_id = $1 LIMIT 1`,
      [flock.venue_id]
    );
    let venueTimezone = null;
    if (venueRows.length) {
      venue.types = venueRows[0].google_types || [];
      // Number(): ml_venues.rating is NUMERIC(2,1), and node-postgres hands NUMERIC back
      // as a STRING.
      venue.user_ratings_total = Number(venueRows[0].review_count) || 0;
      venue.rating = Number(venueRows[0].rating) || 0;
      venue.price_level = Number(venueRows[0].price_level) || 0;
      venueTimezone = venueRows[0].timezone || null;
    }

    // Bail BEFORE the paid weather call: a venue we hold no record of cannot
    // support a busyness claim, so there is nothing to spend a weather unit on.
    if (!hasEnoughData({ known: venueRows.length > 0, reviews: venue.user_ratings_total })) return;

    // Get weather data
    let weather = null;
    if (flock.venue_latitude && flock.venue_longitude) {
      try {
        weather = await getWeather(flock.venue_latitude, flock.venue_longitude);
      } catch (e) {
        // Continue without weather
      }
    }

    // The VENUE's, not the WEB process's UTC.
    const now = new Date();
    const utcOffsetMinutes = offsetMinutesForZone(venueTimezone, now);
    // Set it anyway so a future swap to the ML predictor (which needs it for the event
    // window) stays correct.
    venue.utcOffsetMinutes = utcOffsetMinutes;
    // The zone IS read: generateHourlyForecast below takes it off the venue to decide
    // which hours come next on the venue's own clock.
    venue.timeZone = venueTimezone;

    // Calculate current crowd score on the venue's clock
    const nowClock = venueWallClock(now, utcOffsetMinutes, venueTimezone);
    const currentScore = calculateCrowdScore(venue, weather, nowClock.time);

    // Calculate score at event time on the venue's clock, read through the venue's zone
    // AT the event instant.
    const eventClock = venueWallClock(new Date(flock.event_time), utcOffsetMinutes, venueTimezone);
    const eventScore = calculateCrowdScore(venue, weather, eventClock.time);

    // Generate hourly forecast for next 3 hours, starting on the venue's hour.
    const forecast = generateHourlyForecast(venue, weather, nowClock.hour, 3, nowClock.time);
    const peak = pickPeak(forecast);

    // Decision: alert if venue will be busy (score >= 70) or getting busier
    const willBeBusy = eventScore.score >= 70;
    const gettingBusier = eventScore.score > currentScore.score + 15;
    const peakSoon = Boolean(peak) && peak.score >= PEAK_SCORE;

    if (!willBeBusy && !gettingBusier && !peakSoon) return;

    const { title, body } = buildAlertMessage({
      venueName: flock.venue_name,
      currentScore,
      eventScore,
      peak,
    });

    // Get all accepted members of this flock.
    const proOnly = process.env.PAYWALL_ENABLED === 'true';
    const { rows: candidates } = await pool.query(
      proOnly
        ? `SELECT fm.user_id, us.settings AS user_settings
           FROM flock_members fm
           JOIN users u ON u.id = fm.user_id
           LEFT JOIN user_settings us ON us.user_id = fm.user_id
           WHERE fm.flock_id = $1 AND fm.status = 'accepted' AND u.is_premium = true`
        : `SELECT fm.user_id, us.settings AS user_settings
           FROM flock_members fm
           LEFT JOIN user_settings us ON us.user_id = fm.user_id
           WHERE fm.flock_id = $1 AND fm.status = 'accepted'`,
      [flock.id]
    );

    // Filtered BEFORE the claim below, deliberately.
    let eligible = candidates;
    if (!proOnly) {
      const { paywallEnabled, getPremiumState } = require('./entitlements');
      const listed = candidates.filter((m) => paywallEnabled(m.user_id));
      if (listed.length) {
        const subscribers = new Set();
        for (const m of listed) {
          const state = await getPremiumState(m.user_id);
          if (state.known && state.premium) subscribers.add(m.user_id);
        }
        eligible = candidates.filter((m) => !paywallEnabled(m.user_id) || subscribers.has(m.user_id));
      }
    }
    const members = eligible.filter((m) => wantsCrowdAlerts(m.user_settings));

    if (!members.length) return;

    // Claim BEFORE sending. Losing the race means another instance is already
    // pushing this flock, so stop here rather than double-notifying.
    if (!(await claimAlert(flock.id))) return;

    // Send push to all members.
    const outcomes = await Promise.allSettled(
      members.map((member) => pushAlways(member.user_id, title, body, {
        type: 'crowd_alert',
        flockId: String(flock.id),
        score: String(eventScore.score),
        label: eventScore.label,
      }))
    );

    // "Delivered" means a notification actually reached a device, not that a call
    // returned.
    const results = outcomes.map((o) => (o.status === 'fulfilled' ? o.value : null));
    const countDelivered = (rs) => rs.reduce((n, r) => n + (r && !r.skipped && r.sent > 0 ? 1 : 0), 0);
    const delivered = countDelivered(results);

    // A send still out at the push deadline is not "nothing sent".
    const late = results.filter((r) => r && r.settled && typeof r.settled.then === 'function');
    if (delivered === 0 && late.length > 0) {
      Promise.all(results.map((r) => (r && late.includes(r) ? r.settled.catch(() => r) : r)))
        .then(async (finals) => {
          if (countDelivered(finals) === 0) await releaseAlert(flock.id);
        })
        .catch((err) => console.error(`[CrowdAlerts] late settle failed for flock ${flock.id}:`, err.message));
      return;
    }

    if (delivered === 0) {
      // Drop the claim so a later sweep can retry rather than the flock being
      // permanently marked as alerted.
      await releaseAlert(flock.id);
      return;
    }

    console.log(`[CrowdAlerts] Sent alert for flock ${flock.id} (${flock.venue_name}): score=${eventScore.score}, delivered=${delivered}`);
  } catch (err) {
    console.error(`[CrowdAlerts] Error processing flock ${flock.id}:`, err.message);
  }
}

module.exports = { checkCrowdAlerts };
module.exports.__testables = { offsetMinutesForZone, venueWallClock, buildAlertMessage, pickPeak, hasEnoughData, wantsCrowdAlerts };
