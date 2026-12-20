// An operator comparing themselves to their own past has a POS for that.

const pool = require('../config/database');
const { CITIES } = require('../scripts/ml/config');
const { venueNoun } = require('../utils/venueLabel');
const { spokenClock } = require('./clockWords');

// By the time any function here runs, advisorFacts is fully loaded.
let _facts = null;
function F() {
  if (!_facts) _facts = require('./advisorFacts');
  return _facts;
}

// ─── The floors ─────────────────────────────────────────────────────────────

// Distinct OWNERS other than the asking one that must have posted a reading for the same
// night and band before any cohort number is published.
const MIN_COHORT_REPORTERS = 5;

// How many reporting owners' readings have to round to the number about to be printed.
const MIN_MEDIAN_SUPPORT = 3;

// Corpus venues that must sit in the (city, category, day, hour) cell before a position
// inside it means anything.
const MIN_COHORT_CORPUS_VENUES = 10;

// The published middle reading is rounded to this grid, and the SAME rounding decides
// which readings count as supporting it in guard 8.
const MEDIAN_ROUND_TO = 10;

// Bands are 00-02, 03-05, ...
const BAND_HOURS = 3;

// Long enough that a Friday question still works on the following Thursday, short enough
// that "last night" stays a recent memory.
const OWN_READING_LOOKBACK_DAYS = 14;

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// "9 PM", and "midnight" and "noon" on the hour (services/clockWords.js).
function hour12(h) {
  return spokenClock(h);
}

// TOTAL, because a NaN band is a published NaN.
function bandFor(hour) {
  const raw = Number(hour);
  if (!Number.isFinite(raw)) return null;
  const h = ((raw % 24) + 24) % 24;
  const from = Math.floor(h / BAND_HOURS) * BAND_HOURS;
  return { from, to: from + BAND_HOURS - 1 };
}

function roundToGrid(value) {
  return Math.round(Number(value) / MEDIAN_ROUND_TO) * MEDIAN_ROUND_TO;
}

/**
 * Which grid bucket a reading falls in, which is the same arithmetic the SQL does when it
 * counts guard 8's support.
 */
function bucketOf(value) {
  return roundToGrid(value);
}

/** 'YYYY-MM-DD' on the venue's own wall clock. */
function localDateStr(timeZone, at = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

/** 'YYYY-MM-DD' from whatever the driver hands back. */
function toDateStr(v) {
  if (v instanceof Date) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
  }
  return String(v).slice(0, 10);
}

function weekdayOf(dateStr) {
  const d = new Date(`${dateStr}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d.getUTCDay();
}

/** The city as a person would say it. */
function cityWords(cityKey) {
  const known = CITIES[cityKey];
  if (known && known.name) return known.name;
  return F().externalText(cityKey, { max: 40 }) || 'your city';
}

/** 'bars', 'cafes', 'breweries'. The 13-token vocabulary lives in venueLabel. */
function categoryWords(category) {
  const noun = venueNoun(category);
  if (!noun) return 'venues';
  return /y$/i.test(noun) ? `${noun.slice(0, -1)}ies` : `${noun}s`;
}

/** bottom / middle / top third, which is all a percentile is worth here. */
function bandWords(percentile) {
  if (percentile <= 33) return 'the bottom third';
  if (percentile >= 67) return 'the top third';
  return 'the middle third';
}

// ─── Shared refusals ────────────────────────────────────────────────────────

function refuseNoMembership() {
  return F().makeRefusal({
    id: 'refuse_no_cohort_membership',
    reason: 'This venue is not on our measured map, so there is no city and category group to place it in. A cohort needs a city and a category we hold for you, and we hold neither.',
    whatWouldUnlock: 'This venue entering our measured corpus, which happens on our side with a collection run, not with anything on yours. Your own slider readings build history that does not wait on it.',
  });
}

// Nothing about the cohort is ever taken from a request: the caller supplies an intent id
// and this reads the rest from the venue's own corpus row.
async function cohortKey(placeId) {
  if (!placeId) return null;
  const { rows } = await pool.query(
    `SELECT city, venue_category FROM ml_venues WHERE google_place_id = $1`,
    [placeId]
  );
  const row = rows[0];
  if (!row || !row.city || !row.venue_category) return null;
  return { city: row.city, category: row.venue_category };
}

// Where this venue's own TYPICAL sits inside its city and category cohort, at the venue's
// own strongest slot.

/**
 * `you` is the asking venue's own baseline, which it already owns; `below` and `tied` are
 * counts, never values.
 */
async function cohortBaselineCell({ city, category, day, hour, you }) {
  const { rows } = await pool.query(
    `WITH cohort AS (
       SELECT b.google_place_id, b.baseline::numeric AS baseline
         FROM ml_venue_baselines b
         JOIN ml_venues v ON v.google_place_id = b.google_place_id
        WHERE v.city = $1
          AND v.venue_category = $2
          AND b.day_of_week = $3
          AND b.hour = $4
          AND b.baseline > 0
     )
     SELECT COUNT(*)::int AS venues,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY baseline) AS median_baseline,
            COUNT(*) FILTER (WHERE baseline < $5)::int AS below,
            COUNT(*) FILTER (WHERE baseline = $5)::int AS tied
       FROM cohort`,
    [city, category, day, hour, you]
  );
  const r = rows[0] || {};
  return {
    venues: Number(r.venues || 0),
    medianBaseline: r.median_baseline != null ? Number(r.median_baseline) : null,
    below: Number(r.below || 0),
    tied: Number(r.tied || 0),
  };
}

async function buildCohortStanding(ctx, { now = new Date() } = {}) {
  const facts = F();
  const placeId = ctx.profile.google_place_id;

  const gate = facts.corpusGate(ctx.profile);
  if (gate) return [gate];

  const key = await cohortKey(placeId);
  if (!key) return [refuseNoMembership()];

  const curve = await facts.fetchBaselineCurve(placeId);
  let mine = null;
  for (const row of curve) {
    if (row.day < 0 || row.day > 6 || !(row.baseline > 0)) continue;
    if (!mine || row.baseline > mine.baseline) mine = row;
  }
  if (!mine) {
    return [facts.makeRefusal({
      id: 'refuse_no_curve_slot',
      reason: 'Your own weekly curve does not show a busiest hour we can compare, so there is no slot to place you in.',
      whatWouldUnlock: 'A curve for this venue with measured activity in it. That arrives with a corpus rebuild on our side.',
    })];
  }

  const cell = await cohortBaselineCell({
    city: key.city, category: key.category, day: mine.day, hour: mine.hour, you: mine.baseline,
  });

  const cityName = cityWords(key.city);
  const plural = categoryWords(key.category);
  const weekday = WEEKDAY_NAMES[mine.day];
  const when = `${weekday} ${hour12(mine.hour)}`;

  if (cell.venues < MIN_COHORT_CORPUS_VENUES || cell.medianBaseline == null) {
    return [facts.makeRefusal({
      id: 'refuse_cohort_cell_thin',
      reason: `We hold fewer than ${MIN_COHORT_CORPUS_VENUES} ${cityName} ${plural} that our corpus measured as open at ${when}. A position inside a group that small is an anecdote with a percentage sign on it, so we do not state one.`,
      whatWouldUnlock: `More ${plural} in ${cityName} inside our measured corpus. Collection has been frozen since 2026-05-18, so this one grows on our side rather than yours.`,
    })];
  }

  // Rank without ever printing a value that is not this venue's own: the count below plus
  // half the ties, over the cell.
  const percentile = Math.round(((cell.below + cell.tied / 2) / cell.venues) * 100);
  const median = Math.round(cell.medianBaseline);

  return [
    facts.makeFact({
      id: 'cohort_typical_at_your_peak',
      value: {
        city: key.city, cityName, category: key.category,
        weekday, hour: mine.hour, venues: cell.venues, medianBaseline: median,
      },
      source: 'corpus',
      asOf: facts.CORPUS_AS_OF,
      note: 'Google measured curves from our frozen corpus, collected in spring 2026. It describes that window and no other.',
      label: `Across the ${cell.venues} ${cityName} ${plural} our corpus measured as open at ${when}, the middle of the pack sits at ${median} on the 0 to 100 index. Collected spring 2026 and frozen on 2026-05-18, so read it as what that window looked like, not as this week.`,
    }),
    facts.makeFact({
      id: 'cohort_your_standing',
      value: {
        yourBaseline: Math.round(mine.baseline),
        percentile,
        band: bandWords(percentile),
        venues: cell.venues,
        weekday,
        hour: mine.hour,
      },
      source: 'corpus',
      asOf: facts.CORPUS_AS_OF,
      note: 'A comparison of typicals against typicals. It says nothing about any particular night, yours or anyone else\'s.',
      label: `Your own curve puts your ${when} typical at ${Math.round(mine.baseline)}, which lands in ${bandWords(percentile)} of those ${cell.venues}. That is your usual against their usual, measured spring 2026. No night in it.`,
    }),
  ];
}

// The same night, from other venues' own readings.

/**
 * "Its own" is the asking ACCOUNT's readings, while it is the place's verified, unbanned
 * owner.
 */
async function ownLatestNight(placeId, ownerId, tz, today) {
  const { rows } = await pool.query(
    `SELECT (r.created_at AT TIME ZONE $2)::date AS night,
            EXTRACT(HOUR FROM (r.created_at AT TIME ZONE $2))::int AS hour,
            r.busy_percent::int AS reading
       FROM venue_owner_reports r
       JOIN venue_profiles vp
         ON vp.user_id = r.venue_user_id
        AND vp.google_place_id = r.google_place_id
        AND vp.verified = true
       JOIN users ou ON ou.id = vp.user_id AND ou.is_banned IS NOT TRUE
      WHERE r.google_place_id = $1
        AND r.venue_user_id = $5
        AND r.retracted = false
        AND r.created_at >= NOW() - ($4::text || ' days')::interval
        AND (r.created_at AT TIME ZONE $2)::date < $3::date
      ORDER BY 1 DESC, r.busy_percent DESC
      LIMIT 1`,
    [placeId, tz, today, String(OWN_READING_LOOKBACK_DAYS), ownerId == null ? null : Number(ownerId)]
  );
  const r = rows[0];
  if (!r) return null;
  return {
    night: toDateStr(r.night),
    hour: Number(r.hour),
    reading: Number(r.reading),
  };
}

/** The cohort's night, aggregated INSIDE the query. */
async function cohortNightAggregate({ city, category, askingOwnerId, tz, night, band }) {
  const { rows } = await pool.query(
    `WITH reporters AS (
       SELECT vp.user_id AS owner, MAX(r.busy_percent)::numeric AS peak
         FROM venue_owner_reports r
         JOIN ml_venues v ON v.google_place_id = r.google_place_id
         JOIN venue_profiles vp
           ON vp.user_id = r.venue_user_id
          AND vp.google_place_id = r.google_place_id
          AND vp.verified = true
         JOIN users ou ON ou.id = vp.user_id AND ou.is_banned IS NOT TRUE
        WHERE v.city = $1
          AND v.venue_category = $2
          AND vp.user_id IS NOT NULL
          AND r.retracted = false
          AND (r.created_at AT TIME ZONE $3)::date = $4::date
          AND EXTRACT(HOUR FROM (r.created_at AT TIME ZONE $3))::int BETWEEN $5 AND $6
        GROUP BY vp.user_id
     ),
     middle AS (
       SELECT COUNT(*)::int AS owners,
              COUNT(*) FILTER (WHERE owner IS NOT DISTINCT FROM $7::int)::int AS you,
              -- percentile_DISC, not _cont. Guard 1: _cont interpolates on an
              -- even count and returns the mean of the two middle readings,
              -- which is exactly invertible from either one of them. _disc
              -- returns a value a reporter actually posted.
              percentile_disc(0.5) WITHIN GROUP (ORDER BY peak) AS median_peak
         FROM reporters
     ),
     shown AS (
       -- ::numeric BEFORE the ROUND, and it is load-bearing. round() on a
       -- double is the C library's rint(), which breaks a tie to EVEN: a middle
       -- reading of 45 would round to 40 there and to 50 in roundToGrid(),
       -- which is Math.round and breaks ties upward. Guard 8 would then have
       -- been counted around a number the owner never sees, one grid step away
       -- from the one printed. round() on a numeric breaks ties away from zero,
       -- which is what JavaScript does for the 0-100 values this column holds.
       SELECT owners, you, median_peak,
              ROUND(median_peak::numeric / $8::numeric) * $8::numeric AS grid
         FROM middle
     )
     SELECT s.owners,
            s.you,
            s.median_peak,
            -- Guard 8, whole. The reading has to round to the SAME grid value
            -- the card prints, which is bucket equality rather than a distance
            -- test: a reading exactly half a step above the value rounds to the
            -- next bucket up, and counting it here would have credited the
            -- printed number with support that belongs to its neighbour.
            (SELECT COUNT(*) FROM reporters n
              WHERE ROUND(n.peak / $8::numeric) * $8::numeric = s.grid)::int AS at_value
       FROM shown s`,
    [city, category, tz, night, band.from, band.to,
      askingOwnerId == null ? null : Number(askingOwnerId),
      MEDIAN_ROUND_TO]
  );
  const r = rows[0] || {};
  return {
    owners: Number(r.owners || 0),
    you: Number(r.you || 0),
    medianPeak: r.median_peak != null ? Number(r.median_peak) : null,
    // Guard 8's input: a COUNT of readings that round to the number we would publish,
    // never the readings.
    atValue: Number(r.at_value || 0),
  };
}

/**
 * The cohort's FROZEN typical for the same weekday and band, so the night's median has
 * something to be read beside.
 */
async function cohortBandTypical({ city, category, day, band }) {
  const { rows } = await pool.query(
    `WITH cohort AS (
       SELECT b.google_place_id, AVG(b.baseline)::numeric AS baseline
         FROM ml_venue_baselines b
         JOIN ml_venues v ON v.google_place_id = b.google_place_id
        WHERE v.city = $1
          AND v.venue_category = $2
          AND b.day_of_week = $3
          AND b.hour BETWEEN $4 AND $5
          AND b.baseline > 0
        GROUP BY 1
     )
     SELECT COUNT(*)::int AS venues,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY baseline) AS median_baseline
       FROM cohort`,
    [city, category, day, band.from, band.to]
  );
  const r = rows[0] || {};
  const venues = Number(r.venues || 0);
  if (venues < MIN_COHORT_CORPUS_VENUES || r.median_baseline == null) return null;
  return { venues, medianBaseline: Number(r.median_baseline) };
}

async function buildCohortSameNight(ctx, { now = new Date() } = {}) {
  const facts = F();
  const placeId = ctx.profile.google_place_id;
  const tz = (ctx.mlVenue && ctx.mlVenue.timezone) || 'UTC';

  // No corpus gate here, deliberately.
  const key = await cohortKey(placeId);
  if (!key) return [refuseNoMembership()];

  const today = localDateStr(tz, now);
  const own = await ownLatestNight(placeId, ctx.profile.user_id, tz, today);
  if (!own) {
    return [facts.makeRefusal({
      id: 'refuse_no_reading_of_your_own',
      reason: `We did not have a reading from your room on any finished day in the last ${OWN_READING_LOOKBACK_DAYS} days, so there is nothing of yours to set beside the street.`,
      whatWouldUnlock: 'The busy slider on your dashboard, which is free for every venue. One reading on the day you want to ask about gives this question a your-side.',
    })];
  }

  // A cohort sentence we cannot date is one we do not publish.
  const band = bandFor(own.hour);
  const dow = weekdayOf(own.night);
  const weekday = dow == null ? null : WEEKDAY_NAMES[dow];
  if (!band || !weekday) {
    return [facts.makeRefusal({
      id: 'refuse_unreadable_night',
      reason: 'We could not read the day and hour of your own last reading, so there is no night to compare and nothing we would state about one.',
      whatWouldUnlock: 'A fresh reading from the busy slider on your dashboard. If this keeps happening, tell us and we will look at the record on our side.',
    })];
  }
  const cityName = cityWords(key.city);
  const plural = categoryWords(key.category);
  const window = `${hour12(band.from)} to ${hour12(band.to)}`;

  const out = [facts.makeFact({
    id: 'owner_night_peak',
    value: { night: own.night, hour: own.hour, peakReading: own.reading },
    source: 'owner_report',
    asOf: own.night,
    label: `Your own highest reading on ${facts.shortDate(own.night)}, a ${weekday}, was ${own.reading}, posted around ${hour12(own.hour)}.`,
  })];

  const cohort = await cohortNightAggregate({
    city: key.city,
    category: key.category,
    askingOwnerId: ctx.profile.user_id,
    tz,
    night: own.night,
    band,
  });

  // Two conditions, ONE refusal, and the copy never says which of them bit.
  const others = Math.max(0, cohort.owners - cohort.you);
  const enoughOwners = others >= MIN_COHORT_REPORTERS && cohort.medianPeak != null;
  // Three reporting owners posted a reading that rounds to the number about to be
  // printed, so the number describes three businesses and names none of them.
  const supported = cohort.atValue >= MIN_MEDIAN_SUPPORT;
  if (!enoughOwners || !supported) {
    out.push(facts.makeRefusal({
      id: 'refuse_cohort_thin_reporters',
      reason: `We do not hold readings from ${MIN_COHORT_REPORTERS} other ${cityName} ${plural} for ${window} that ${weekday} that land on a middle value ${MIN_MEDIAN_SUPPORT} of them could each have posted, so there is no street number to give you. Under that floor, and when the readings we do hold land nowhere near each other, a middle value sits close enough to one venue's own reading to name them, and venues are findable on a map in a way people are not.`,
      whatWouldUnlock: `${MIN_COHORT_REPORTERS} venues near you, in your category, under ${MIN_COHORT_REPORTERS} separate owners, posting readings for the same hours. We do not say how many have so far, and we do not say which of those two conditions this night missed. Both are facts about which of your neighbours reported and what they said, and they are theirs, not ours to hand over.`,
    }));
    return out;
  }

  const median = roundToGrid(cohort.medianPeak);
  // The count sentence is the FLOOR and never the count.
  const whoReported = cohort.you > 0
    ? `You and at least ${MIN_COHORT_REPORTERS} other ${cityName} ${plural}`
    : `At least ${MIN_COHORT_REPORTERS} ${cityName} ${plural}`;
  out.push(facts.makeFact({
    id: 'cohort_night_median',
    value: {
      night: own.night,
      weekday,
      hourFrom: band.from,
      hourTo: band.to,
      otherVenuesAtLeast: MIN_COHORT_REPORTERS,
      yourReadingCounted: cohort.you > 0,
      medianReading: median,
    },
    source: 'cohort_reported',
    asOf: own.night,
    note: 'The middle reading of the whole group, rounded to the nearest 10, and the floor on how many other venues stand behind it. We never publish how many reported, a single venue\'s number, a highest, a lowest, a spread or a name.',
    label: `${whoReported} posted readings for ${window} that ${weekday}. The middle of those readings was about ${median} on the 0 to 100 index, which we round to the nearest ${MEDIAN_ROUND_TO} and never state more finely.`,
  }));

  const typical = await cohortBandTypical({
    city: key.city, category: key.category, day: dow, band,
  });
  if (typical) {
    out.push(facts.makeFact({
      id: 'cohort_band_typical',
      value: {
        weekday, hourFrom: band.from, hourTo: band.to,
        venues: typical.venues, medianBaseline: Math.round(typical.medianBaseline),
      },
      source: 'corpus',
      asOf: facts.CORPUS_AS_OF,
      note: 'A Google measured typical from the frozen corpus, next to a set of live readings. Two different kinds of number, put side by side. Subtracting one from the other is not a measurement of anything.',
      label: `For scale, the same group's frozen typical for ${weekday} ${window} sits at ${Math.round(typical.medianBaseline)} across ${typical.venues} ${plural}, measured spring 2026.`,
    }));
  }

  return out;
}

module.exports = {
  buildCohortStanding,
  buildCohortSameNight,
  // Floors and helpers, exported for the standing test.
  MIN_COHORT_REPORTERS,
  MIN_COHORT_CORPUS_VENUES,
  MIN_MEDIAN_SUPPORT,
  MEDIAN_ROUND_TO,
  BAND_HOURS,
  OWN_READING_LOOKBACK_DAYS,
  bandFor,
  roundToGrid,
  bucketOf,
  toDateStr,
  bandWords,
  cityWords,
  categoryWords,
  localDateStr,
};
