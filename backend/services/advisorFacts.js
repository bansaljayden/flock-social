// Every answer this module produces is a typed FACT carrying {id, value, source, asOf} or
// a typed REFUSAL carrying {status:'refused', reason, whatWouldUnlock}.

const pool = require('../config/database');
const mlPredictor = require('./mlPredictor');
const crowdEngine = require('./crowdEngine');
const weatherService = require('./weatherService');
const venueCorpus = require('./venueCorpus');
const gameNights = require('./gameNights');
const { moderateText } = require('../utils/moderation');
const { INTAKE_COLUMNS } = require('../validators/venueIntake');

// Where a fact may come from: the confidenceBasis values of
// crowdEngine.describePredictionSupport, plus the advisor's own.
const FACT_SOURCES = new Set([
  'model_holdout', 'user_reports', 'category_pattern', 'model_unverified_axis',
  'intake', 'owner_report', 'votes', 'events', 'weather',
  'served_prediction', 'google_baseline', 'arithmetic',
  // The opening hours on the venue's Google listing, as the dashboard's card
  // reads them: a day the listing has the venue shut.
  'google_listing',
  // 'corpus' is the FROZEN BestTime/Google corpus quoted as a distribution rather than as
  // a curve for one venue, and every fact carrying it also carries CORPUS_AS_OF.
  'corpus', 'cohort_reported',
  // The venue's own table unit (services/tableInsights.js): seatings, turn and wait
  // figures and table readings, measured at this venue.
  'table_sensor',
]);

// Sources that are the owner's own testimony.
const OWNER_SOURCES = new Set(['intake', 'owner_report']);
const OWNER_ID_PREFIXES = ['intake_', 'owner_'];

const CORPUS_AS_OF = '2026-05-18 (corpus frozen, collected spring 2026)';

// How near an event has to be for the events card.
const EVENT_RADIUS_KM = 1.0;

// How many days may clear the 85% band before the band has told us nothing.
const FLAT_CURVE_MIN_DAYS = 6;

// The anchor enum, in words an owner would recognise.
const ANCHOR_WORDS = Object.freeze({
  stadium_arena: 'a stadium or arena',
  college_campus: 'a college campus',
  transit_hub: 'a transit hub',
  office_district: 'an office district',
  theater_music_hall: 'a theater or music hall',
  hotel_cluster: 'hotels',
  beach_boardwalk: 'a beach or boardwalk',
  nightlife_strip: 'a nightlife strip',
  highway_stop: 'a highway stop',
  hospital: 'a hospital',
  shopping_center: 'a shopping center',
});

// Which anchors a ticketed-events feed can even see.
const TICKETED_ANCHORS = new Set(['stadium_arena', 'theater_music_hall']);

function anchorWords(types) {
  return types.map((t) => ANCHOR_WORDS[t] || t).join(', ');
}

// Enforced at construction so a bad string throws in a test instead of shipping.
const BANNED_COPY = ['—', 'seamless', 'effortless', 'unlock deeper', 'personalize your experience'];
function assertCleanCopy(text, where) {
  const lower = String(text).toLowerCase();
  for (const banned of BANNED_COPY) {
    if (lower.includes(banned)) {
      throw new Error(`advisor copy violates house rules (${where}): contains "${banned === '—' ? 'em dash' : banned}"`);
    }
  }
}

// assertCleanCopy above guards copy WE wrote.
const EXTERNAL_TEXT_MAX = 80;
const DASH_CODEPOINTS = new Set([0x2012, 0x2013, 0x2014, 0x2015, 0x2212]);
function isControlCp(cp) {
  return cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f);
}
function isInvisibleCp(cp) {
  return (cp >= 0x200b && cp <= 0x200f)   // zero width, LTR/RTL marks
    || (cp >= 0x202a && cp <= 0x202e)     // bidi embedding and overrides
    || (cp >= 0x2066 && cp <= 0x2069)     // bidi isolates
    || cp === 0xfeff;                     // byte order mark
}

function externalText(value, { max = EXTERNAL_TEXT_MAX } = {}) {
  if (value === null || value === undefined) return null;
  let s = '';
  for (const ch of String(value)) {
    const cp = ch.codePointAt(0);
    if (isInvisibleCp(cp)) continue;                      // dropped outright
    if (DASH_CODEPOINTS.has(cp)) { s += '-'; continue; }  // swapped, not refused
    if (isControlCp(cp)) { s += ' '; continue; }
    if (ch === '{' || ch === '}') continue;               // never imitate {{fact:id}}
    s += ch;
  }
  s = s.replace(/\s+/g, ' ').trim();
  if (!s) return null;
  // The ellipsis is three characters and counts against the cap: the point of
  // the cap is the byte count that reaches the prompt, not a tidy number.
  if (s.length > max) s = `${s.slice(0, max - 3).trimEnd()}...`;
  // Whatever survives has to be printable inside our own copy without throwing.
  for (const banned of BANNED_COPY) {
    if (DASH_CODEPOINTS.has(banned.codePointAt(0))) continue; // normalised above
    if (s.toLowerCase().includes(banned)) {
      const escaped = banned.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      s = s.replace(new RegExp(escaped, 'ig'), '').replace(/\s+/g, ' ').trim();
    }
  }
  return s || null;
}

// Three intake columns are free text a PERSON typed: event_note, anchor_note and quirks
// (validators/venueIntake.js INTAKE_TEXT_FIELDS).

// Caps for the PROMPT, not for the column.
const OWNER_TEXT_MAX = Object.freeze({ event_note: 120, anchor_note: 200, quirks: 400 });

/** Fenced and screened owner prose, or null when there is nothing safe to print. */
function ownerText(value, max) {
  const fenced = externalText(value, { max });
  if (!fenced) return null;
  if (!moderateText(fenced).allowed) return null;
  return fenced;
}

/**
 * One owner-typed column, resolved into either prose or the refusal that explains its
 * absence.
 */
function ownerProse(raw, max, { promptId, promptReason, promptUnlock }) {
  const text = ownerText(raw, max);
  if (text) return { text, refusal: null };
  if (typeof raw !== 'string' || raw.trim() === '') {
    return {
      text: null,
      refusal: makeRefusal({ id: promptId, reason: promptReason, whatWouldUnlock: promptUnlock }),
    };
  }
  return {
    text: null,
    refusal: makeRefusal({
      id: `withheld_${promptId.replace(/^prompt_/, '')}`,
      reason: 'There is something written in this field that we are not able to print back to you.',
      whatWouldUnlock: 'Rewording it in venue settings. We read this field back word for word, so it passes the same check as every other piece of written text in Flock.',
    }),
  };
}

// ─── Fact and refusal constructors ───────────────────────────────────────────

/** The only way a fact exists. */
function makeFact(input) {
  if (!input || typeof input !== 'object') throw new TypeError('fact: not an object');
  const { id, value, source, asOf } = input;
  if (typeof id !== 'string' || !id) throw new TypeError('fact: id required');
  if (value === undefined) throw new TypeError(`fact ${id}: value required`);
  if (typeof source !== 'string' || !FACT_SOURCES.has(source)) {
    throw new TypeError(`fact ${id}: a fact without a known source is unconstructible (got "${source}")`);
  }
  if (typeof asOf !== 'string' || !asOf) throw new TypeError(`fact ${id}: asOf required`);

  const ownerShaped = OWNER_ID_PREFIXES.some((p) => id.startsWith(p));
  if (ownerShaped && !OWNER_SOURCES.has(source)) {
    throw new TypeError(`fact ${id}: an owner assertion may not be restated as measurement (source "${source}")`);
  }

  const fact = { id, value, source, asOf };
  if (OWNER_SOURCES.has(source)) fact.attribution = 'owner_asserted';
  if (source === 'arithmetic') {
    if (!Array.isArray(input.from) || input.from.length === 0 || !input.from.every((f) => typeof f === 'string' && f)) {
      throw new TypeError(`fact ${id}: arithmetic facts need a non-empty \`from\` list of fact ids`);
    }
    fact.from = [...input.from];
  }
  // See "The owner's own prose" above: this flag is what keeps a sentence a person typed
  // out of the placeholder grammar.
  if (input.textOnly === true) {
    if (!OWNER_SOURCES.has(source)) {
      throw new TypeError(`fact ${id}: only the owner's own testimony can be owner prose (source "${source}")`);
    }
    if (typeof value !== 'string' || !value.trim()) {
      throw new TypeError(`fact ${id}: owner prose needs a non-empty string value`);
    }
    if (input.unit !== undefined) {
      throw new TypeError(`fact ${id}: owner prose has no unit. A unit is a rendering rule for a number.`);
    }
    fact.textOnly = true;
  }
  for (const k of ['label', 'note']) {
    if (input[k] !== undefined) {
      assertCleanCopy(input[k], `fact ${id} ${k}`);
      fact[k] = String(input[k]);
    }
  }
  for (const k of ['gate', 'predictionMethod', 'unit']) {
    if (input[k] !== undefined) fact[k] = input[k];
  }
  // Which arithmetic made a forecast number while a serving switch is on
  // (crowdEngine.describeServedArithmetic).
  if (typeof input.numberSource === 'string' && input.numberSource) fact.numberSource = input.numberSource;
  return Object.freeze(fact);
}

/** Refusals are data, with the same construction discipline as facts. */
function makeRefusal({ id, reason, whatWouldUnlock }) {
  if (typeof id !== 'string' || !id) throw new TypeError('refusal: id required');
  if (typeof reason !== 'string' || !reason) throw new TypeError(`refusal ${id}: reason required`);
  if (typeof whatWouldUnlock !== 'string' || !whatWouldUnlock) {
    throw new TypeError(`refusal ${id}: whatWouldUnlock required. A refusal that does not name the missing data is a dead end, not a refusal.`);
  }
  assertCleanCopy(reason, `refusal ${id} reason`);
  assertCleanCopy(whatWouldUnlock, `refusal ${id} whatWouldUnlock`);
  return Object.freeze({ id, status: 'refused', reason, whatWouldUnlock });
}

const isRefusal = (entry) => !!entry && entry.status === 'refused';

// Questions Roost never answers, each with the reason it gives.
const HARD_REFUSALS = {
  // Nothing an owner reads explains why a prediction moved.
  causalWhy: () => makeRefusal({
    id: 'refuse_causal_why',
    reason: 'We do not explain why a number moved. Any cause we named would be a guess dressed as analysis, and our own measurements say the model cannot support one.',
    whatWouldUnlock: 'A season of your own slider readings and user reports at your venue. Those observe your room directly, which the model does not.',
  }),
  competitorComparison: () => makeRefusal({
    id: 'refuse_competitor_comparison',
    reason: 'We do not compare you to named venues or explain their nights.',
    whatWouldUnlock: 'Live readings from enough nearby venues that a comparison would measure the street instead of guessing at it. That data does not exist yet.',
  }),
  // The budget-privacy invariant has no venue-side exception.
  flockBudgets: () => makeRefusal({
    id: 'refuse_flock_budgets',
    reason: 'What groups submit as budgets is private to them. We never show it to a venue, alone or in an aggregate.',
    whatWouldUnlock: 'Nothing. This stays closed by design.',
  }),
  // Also enforced structurally in makeFact; this is the intent-level answer.
  ownerBeliefAsMeasurement: () => makeRefusal({
    id: 'refuse_owner_belief_as_measurement',
    reason: 'What you told us stays labeled as what you told us. We do not restate your own answers as measurements.',
    whatWouldUnlock: 'Nothing. The labeling is the point.',
  }),
};

function stripOrderingFact(you, competitor, now = new Date()) {
  const hedge = require('../routes/venueDashboard').__test || {};
  const { stripOrderingClaim, STRIP_ORDERING_MIN_GAP } = hedge;
  const claim = typeof stripOrderingClaim === 'function' ? stripOrderingClaim(you, competitor) : null;
  if (!claim) {
    return makeRefusal({
      id: 'refuse_strip_ordering',
      reason: 'Too close to call. We only state an order between two venues when the gap is wide enough that our measured error cannot flip it, and only when both sides were model scored.',
      whatWouldUnlock: 'A wider gap between the two forecasts, or model scores on both sides. Inside the gap there is no honest ordering to state.',
    });
  }
  return makeFact({
    id: 'strip_ordering',
    value: { claim, minGap: STRIP_ORDERING_MIN_GAP },
    source: 'model_holdout',
    asOf: now.toISOString(),
    gate: 'corpus_status=baselines',
  });
}

// ─── Corpus gating ───────────────────────────────────────────────────────────

/** Null when model-backed facts may be built, otherwise the refusal to show in their place. */
function corpusGate(profile) {
  if (venueCorpus.hasModelBackedData(profile)) return null;
  const status = profile?.corpus_status;
  return makeRefusal({
    id: 'refuse_no_baseline',
    reason: venueCorpus.corpusSummary(profile),
    // The path is the only thing this field owes them.
    whatWouldUnlock: status === 'venue_only'
      ? 'Crowd history for this venue. Collecting it is on our side, not something you can do.'
      : 'Your own slider readings build history for your venue, and that does not depend on us.',
  });
}

// ─── Context ─────────────────────────────────────────────────────────────────

/**
 * One profile read (intake columns + corpus columns) plus the ml_venues row when the
 * venue is in the corpus.
 */
async function getVenueContext(userId) {
  const { rows } = await pool.query(
    `SELECT user_id, google_place_id, verified, verification_requested_at, business_name, updated_at,
            created_at, corpus_status, corpus_baseline_rows, corpus_checked_at,
            ${INTAKE_COLUMNS.join(', ')}
       FROM venue_profiles WHERE user_id = $1`,
    [userId]
  );
  const profile = rows[0];
  if (!profile) return null;

  let mlVenue = null;
  if (profile.google_place_id) {
    const r = await pool.query(
      `SELECT name, latitude, longitude, venue_category, google_types,
              price_level, rating, review_count, timezone
         FROM ml_venues WHERE google_place_id = $1`,
      [profile.google_place_id]
    );
    mlVenue = r.rows[0] || null;
  }
  return { profile, mlVenue };
}

const { validTimeZone, DEFAULT_VENUE_TIMEZONE } = require('../utils/venueZone');

// Each lazy, as readCard below: loading this service does not load a router.
const KNOWN_ZONE_READERS = [
  (placeId) => require('../routes/venueDashboard').cachedTimeZone(placeId),
  (placeId) => require('./placeDetailsCache').cachedTimeZone(placeId),
];

function venueTimeZone(ctx) {
  const own = validTimeZone(ctx && ctx.mlVenue ? ctx.mlVenue.timezone : null);
  if (own) return own;
  const placeId = ctx && ctx.profile ? ctx.profile.google_place_id : null;
  if (typeof placeId === 'string' && placeId) {
    for (const read of KNOWN_ZONE_READERS) {
      try {
        const zone = validTimeZone(read(placeId));
        if (zone) return zone;
      } catch { /* the next reader, then the default */ }
    }
  }
  return DEFAULT_VENUE_TIMEZONE;
}

// Where the venue is on the map: its corpus row, else, for a venue with no crowd history,
// where its Google listing puts it. The listing is read through the dashboard forecast, which
// keeps it for the hour, so this is a lookup only when nothing has read it yet.
async function venuePosition(ctx, userId, { fromListing = true } = {}) {
  const m = ctx && ctx.mlVenue;
  if (m && m.latitude != null && m.longitude != null) {
    return { latitude: Number(m.latitude), longitude: Number(m.longitude) };
  }
  const p = ctx && ctx.profile;
  if (!fromListing || !p || typeof p.google_place_id !== 'string' || !p.google_place_id || !p.verified) return null;
  if (!corpusGate(p)) return null;
  await readCard(ctx, userId);
  try {
    const spot = require('../routes/venueDashboard').cachedPosition(p.google_place_id);
    return spot && Number.isFinite(spot.latitude) && Number.isFinite(spot.longitude) ? spot : null;
  } catch {
    return null;
  }
}

// ─── Clock helpers ───────────────────────────────────────────────────────────

const ZONE_FORMATTERS = new Map();
const ZONE_FORMATTERS_KEPT = 64;
function zoneFormatter(timeZone) {
  let dtf = ZONE_FORMATTERS.get(timeZone);
  if (!dtf) {
    dtf = new Intl.DateTimeFormat('en-US', {
      timeZone, hour12: false,
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    });
    if (ZONE_FORMATTERS.size >= ZONE_FORMATTERS_KEPT) ZONE_FORMATTERS.delete(ZONE_FORMATTERS.keys().next().value);
    ZONE_FORMATTERS.set(timeZone, dtf);
  }
  return dtf;
}

/** UTC offset in minutes for an IANA zone at an instant, or null. */
function tzOffsetMinutes(timeZone, at = new Date()) {
  if (!timeZone) return null;
  try {
    const dtf = zoneFormatter(timeZone);
    const parts = {};
    for (const p of dtf.formatToParts(at)) parts[p.type] = p.value;
    const asUTC = Date.UTC(
      Number(parts.year), Number(parts.month) - 1, Number(parts.day),
      Number(parts.hour) % 24, Number(parts.minute)
    );
    return Math.round((asUTC - at.getTime()) / 60000);
  } catch {
    return null;
  }
}

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// "9 PM", and "midnight" and "noon" on the hour (services/clockWords.js): the
// labels the cards print and the answers Roost writes say an hour one way.
const { spokenClock } = require('./clockWords');
function hour12(h) {
  return spokenClock(h);
}

// hour12 above takes a bare hour.
function clockTime(value) {
  const m = /^(\d{1,2}):([0-5]\d)/.exec(String(value === null || value === undefined ? '' : value).trim());
  if (!m) return null;
  const h = Number(m[1]);
  if (!Number.isInteger(h) || h > 23) return null;
  return spokenClock(h, m[2]);
}

function toDateStr(v) {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}

// An owner reading their own card sees "Aug 22" everywhere else on it, so a raw ISO
// string dropped into the middle of a sentence is the column name leaking into copy.
function shortDate(value) {
  const s = String(value);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return s;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (Number.isNaN(d.getTime())) return s;
  const opts = { month: 'short', day: 'numeric', timeZone: 'UTC' };
  if (d.getUTCFullYear() !== new Date().getUTCFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString('en-US', opts);
}

/** The venue-shaped object mlPredictor.predictBusyness scores from. */
function venueForScoring(ctx, now = new Date()) {
  const m = ctx.mlVenue;
  if (!m) return null;
  return {
    place_id: ctx.profile.google_place_id,
    google_place_id: ctx.profile.google_place_id,
    name: m.name || ctx.profile.business_name || '',
    rating: m.rating != null ? Number(m.rating) : null,
    user_ratings_total: m.review_count != null ? Number(m.review_count) : null,
    price_level: m.price_level != null ? Number(m.price_level) : null,
    types: Array.isArray(m.google_types) ? m.google_types : [],
    location: { latitude: Number(m.latitude), longitude: Number(m.longitude) },
    utcOffsetMinutes: tzOffsetMinutes(m.timezone, now),
    // The zone itself, not only today's offset from it.
    timeZone: typeof m.timezone === 'string' && m.timezone ? m.timezone : null,
  };
}

/** The venue's "today", server-Date shaped, per the /intelligence idiom. */
function venueBaseDate(utcOffsetMinutes, now) {
  const clock = crowdEngine.venueLocalNow(utcOffsetMinutes, now);
  const localDay = clock ? clock.day : now.getDay();
  const base = new Date(now);
  base.setDate(base.getDate() + crowdEngine.weekdayOffset(base.getDay(), localDay));
  return base;
}

/**
 * A field read and arithmetic, no forecast: the route reads a question's day against it
 * (routes/advisor.js readingFor).
 */
function venueToday(ctx, { now = new Date() } = {}) {
  // Read once per venue context and instant (TODAY_READ below): the route asks
  // for it several times a question.
  const at = now && typeof now.getTime === 'function' ? now.getTime() : null;
  const keep = Boolean(ctx) && typeof ctx === 'object' && at !== null;
  const seen = keep ? TODAY_READ.get(ctx) : null;
  if (seen && seen.has(at)) {
    const kept = seen.get(at);
    return kept ? { ...kept } : null;
  }
  const venue = ctx && ctx.mlVenue ? venueForScoring(ctx, now) : null;
  let today = null;
  if (venue) {
    const base = venueBaseDate(venue.utcOffsetMinutes, now);
    // The hour on the venue's clock too, for the small hours (routes/advisor.js
    // inSmallHours), on the same fallback venueBaseDate reads.
    const clock = crowdEngine.venueLocalNow(venue.utcOffsetMinutes, now);
    today = { date: base.toISOString().slice(0, 10), weekday: WEEKDAY_NAMES[base.getDay()], hour: clock ? clock.hour : now.getHours() };
  }
  if (keep) {
    if (!TODAY_READ.has(ctx)) TODAY_READ.set(ctx, new Map());
    TODAY_READ.get(ctx).set(at, today);
  }
  return today ? { ...today } : null;
}
// A context is one request's (getVenueContext), so its entries go when it does.
const TODAY_READ = new WeakMap();

const intakeAsOf = (profile) =>
  profile.updated_at ? `owner-set ${toDateStr(profile.updated_at)}` : 'owner-set (date not recorded)';

// The venue's Google-derived weekly curve says which hours the building actually runs,
// per weekday, and every scan below walks THOSE hours.

const CURVE_MEMO = '__baselineCurveByPlaceId';
function curveMemo(ctx) {
  if (!ctx || typeof ctx !== 'object') return null;
  if (!ctx[CURVE_MEMO]) {
    try {
      Object.defineProperty(ctx, CURVE_MEMO, {
        value: new Map(), enumerable: false, writable: false, configurable: true,
      });
    } catch {
      // A context somebody else sealed is a context we do not own. Read the
      // table rather than throwing inside a fact builder.
      return null;
    }
  }
  return ctx[CURVE_MEMO] || null;
}

async function fetchBaselineCurve(placeId, ctx = null) {
  const memo = curveMemo(ctx);
  // A venue with no rows has an empty curve, which is a real answer, and `[]`
  // is truthy: a memoised empty week is a hit rather than a second read.
  let rows = memo ? memo.get(placeId) : null;
  if (!rows) {
    const read = await pool.query(
      `SELECT day_of_week, hour, baseline, source, updated_at
         FROM ml_venue_baselines
        WHERE google_place_id = $1`,
      [placeId]
    );
    rows = read.rows;
    if (memo) memo.set(placeId, rows);
  }

  // Handing them to the predictor's cache turns every one of those lookups into a hit.
  mlPredictor.primeBaselineCache(placeId, rows);

  return rows
    .map((r) => ({ day: Number(r.day_of_week), hour: Number(r.hour), baseline: Number(r.baseline) }))
    .filter((r) => Number.isFinite(r.day) && Number.isFinite(r.hour) && Number.isFinite(r.baseline));
}

/** Hours with any recorded activity, per weekday (0=Sunday), ascending. */
function openHoursByDay(curve) {
  const days = Array.from({ length: 7 }, () => []);
  for (const r of curve) {
    if (r.day >= 0 && r.day <= 6 && r.baseline > 0) days[r.day].push(r.hour);
  }
  for (const list of days) list.sort((a, b) => a - b);
  return days;
}

// The product's rule elsewhere is that the hours before 5 AM belong to the night before
// (crowdEngine.sameNightOffset).
const NIGHT_TAIL_LAST_HOUR = 4;

/** The small hours of weekday `day` that carry on the night before, ascending. */
function nightTailHours(openByDay, day) {
  const before = openByDay[(day + 6) % 7] || [];
  if (!before.includes(23)) return [];
  const own = new Set(openByDay[day] || []);
  const tail = [];
  for (let h = 0; h <= NIGHT_TAIL_LAST_HOUR && own.has(h); h += 1) tail.push(h);
  return tail;
}

// What an owner reads for a peak in the small hours: the night it belongs to.
function weekAheadPeakLabel({ weekday, hour, score, afterMidnight = false }) {
  return `${weekday}${afterMidnight ? ' night' : ''} projects busiest around ${hour12(hour)}, at ${score} on our 0 to 100 index. This is an estimate, not a promise of foot traffic.`;
}
function afterMidnightNote(weekday) {
  const next = WEEKDAY_NAMES[(WEEKDAY_NAMES.indexOf(weekday) + 1) % 7];
  return `This peak is in the small hours, early on ${next}. It belongs to ${weekday} night.`;
}

/** The curve's own busiest hour per weekday, or null where nothing registers. */
function busiestHourByDay(curve) {
  const best = Array.from({ length: 7 }, () => null);
  for (const r of curve) {
    if (r.day < 0 || r.day > 6 || r.baseline <= 0) continue;
    if (best[r.day] === null || r.baseline > best[r.day].baseline) best[r.day] = { hour: r.hour, baseline: r.baseline };
  }
  return best.map((b) => (b ? b.hour : null));
}

/** The strongest scored day in a week-ahead fact list, or null. */
function strongestPeak(entries) {
  let best = null;
  for (const f of entries) {
    if (isRefusal(f) || !f.id || !String(f.id).startsWith('peak_')) continue;
    const score = Number(f.value && f.value.peakScore);
    if (!Number.isFinite(score)) continue;
    if (!best || score > Number(best.value.peakScore)) best = f;
  }
  return best;
}

/** Mean of the positive baseline hours per weekday: the day's typical strength. */
function dayMeans(curve) {
  const sums = Array.from({ length: 7 }, () => ({ total: 0, n: 0 }));
  // A night's small hours count toward the night they carry on, so a club's
  // strongest days are its Friday and Saturday, not its Saturday and Sunday.
  const open = openHoursByDay(curve);
  const tails = open.map((_, day) => new Set(nightTailHours(open, day)));
  for (const r of curve) {
    if (r.day < 0 || r.day > 6 || r.baseline <= 0) continue;
    const day = tails[r.day].has(r.hour) ? (r.day + 6) % 7 : r.day;
    sums[day].total += r.baseline;
    sums[day].n += 1;
  }
  return sums.map((s, day) => (s.n > 0 ? { day, mean: s.total / s.n } : null)).filter(Boolean);
}

// ─── Card 1: Week ahead ──────────────────────────────────────────────────────
function weekAheadSourceNote(numberSource) {
  if (typeof numberSource !== 'string') return null;
  const reading = /^live_reading_([1-9]|1[0-2])h$/.exec(numberSource);
  if (reading) {
    const hours = Number(reading[1]);
    return `This is your venue's live reading from ${hours === 1 ? 'an hour' : `${hours} hours`} earlier, carried forward. The crowd model did not make this number.`;
  }
  if (numberSource === 'venue_pattern_live') {
    return "Made from your venue's usual weekly pattern and its recent live readings. The crowd model did not make this number.";
  }
  if (numberSource === 'venue_pattern') {
    return "Made from your venue's usual weekly pattern. The crowd model did not make this number.";
  }
  return null;
}

async function buildWeekAhead(ctx, { now = new Date(), userId, nightInProgress = false } = {}) {
  const gate = corpusGate(ctx.profile);
  if (gate) return [gate];
  if (!ctx.mlVenue) {
    // 'baselines' with no ml_venues row is a drifted corpus; refuse honestly
    // rather than scoring a venue we cannot shape.
    return [makeRefusal({
      id: 'refuse_no_corpus_row',
      reason: 'We hold crowd history for this venue but its record is missing, so no forecast can be built right now.',
      whatWouldUnlock: 'A recheck on our side. Nothing on yours.',
    })];
  }

  const venue = venueForScoring(ctx, now);
  const weather = await weatherService.getWeather(
    venue.location.latitude, venue.location.longitude, { userId }
  ).catch(() => null);
  const base = venueBaseDate(venue.utcOffsetMinutes, now);
  // Cards 2 and 3 read this same curve later in the same request. ctx carries
  // the memo that makes all of that one query.
  const curve = await fetchBaselineCurve(ctx.profile.google_place_id, ctx);
  const openByDay = openHoursByDay(curve);
  // The venue's own clock, or the server's when the venue has no zone on file, the same
  // fallback venueBaseDate uses.
  if (nightInProgress) {
    const clock = crowdEngine.venueLocalNow(venue.utcOffsetMinutes, now) || { day: now.getDay(), hour: now.getHours() };
    if (nightTailHours(openByDay, clock.day).includes(clock.hour)) base.setDate(base.getDate() - 1);
  }
  const out = [];

  for (let d = 0; d <= 6; d++) {
    const day = new Date(base);
    day.setDate(day.getDate() + d);
    const date = day.toISOString().slice(0, 10);
    const weekday = WEEKDAY_NAMES[day.getDay()];

    // The venue's own hours for this weekday.
    const lastNight = new Set(nightTailHours(openByDay, day.getDay()));
    const scanHours = [
      ...openByDay[day.getDay()].filter((h) => !lastNight.has(h)).map((h) => ({ h, afterMidnight: false })),
      ...nightTailHours(openByDay, (day.getDay() + 1) % 7).map((h) => ({ h, afterMidnight: true })),
    ];
    if (!scanHours.length) {
      // A day whose only hours are the end of the night before has no night
      // of its own, and saying the curve shows nothing on it would be false.
      const before = WEEKDAY_NAMES[(day.getDay() + 6) % 7];
      out.push(makeRefusal({
        id: `refuse_peak_${date}`,
        reason: lastNight.size
          ? `Your Google profile's curve shows ${weekday} only as the small hours of ${before} night, so there is no ${weekday} peak of its own to project.`
          : `Your Google profile's curve shows no activity on ${weekday}, so there is no peak to project for that day.`,
        whatWouldUnlock: 'Google recording activity for that day, or your own slider readings building a curve of your own.',
      }));
      continue;
    }

    let peak = null;
    for (const { h, afterMidnight } of scanHours) {
      const ts = new Date(day);
      if (afterMidnight) ts.setDate(ts.getDate() + 1);
      ts.setHours(h, 0, 0, 0);
      try {
        const r = await mlPredictor.predictBusyness(venue, weather, ts, { userId });
        if (r && Number.isFinite(Number(r.score)) && (!peak || Number(r.score) > peak.score)) {
          peak = {
            score: Number(r.score), hour: h, afterMidnight,
            method: r.predictionMethod || 'rule_engine',
            modelVersion: r.modelVersion || null,
            // Null with both switches off.
            numberSource: crowdEngine.describeServedArithmetic(r),
          };
        }
      } catch { /* one dead hour does not kill the day; a day with no hours refuses below */ }
    }

    if (!peak) {
      out.push(makeRefusal({
        id: `refuse_peak_${date}`,
        reason: `No forecast for ${weekday}. The model returned nothing for that day.`,
        whatWouldUnlock: 'A model score for that day. This is usually transient.',
      }));
      continue;
    }
    if (peak.method !== 'ml') {
      // A rule-engine number is a category prior: the same figure for every venue like
      // this one.
      out.push(makeRefusal({
        id: `refuse_peak_${date}`,
        reason: `${weekday} was scored by category rules, not by the model, so the number would be the same for every venue like yours. We do not present that as your forecast.`,
        whatWouldUnlock: 'A model scored day for this venue. The baseline curve exists, so this is usually transient.',
      }));
      continue;
    }

    const support = crowdEngine.describePredictionSupport('ml', 0);
    // Nothing is added with both switches off.
    const servedNote = weekAheadSourceNote(peak.numberSource);
    const note = [servedNote, peak.afterMidnight ? afterMidnightNote(weekday) : null].filter(Boolean).join(' ');
    out.push(makeFact({
      ...(peak.numberSource ? { numberSource: peak.numberSource } : {}),
      ...(note ? { note } : {}),
      id: `peak_${date}`,
      value: {
        date, weekday, peakHour: peak.hour, peakScore: peak.score, modelVersion: peak.modelVersion,
        ...(peak.afterMidnight ? { afterMidnight: true } : {}),
      },
      source: support.basis,
      asOf: now.toISOString(),
      predictionMethod: 'ml',
      gate: 'corpus_status=baselines',
      unit: '0-100 index',
      label: weekAheadPeakLabel({ weekday, hour: peak.hour, score: peak.score, afterMidnight: peak.afterMidnight }),
    }));
  }
  return out;
}

// A day of the week above that the venue's own curve has no hours of its own on: no
// activity at all, or only the small hours of the night before.
const SHUT_DAY_REASON = /^Your Google profile's curve shows (?:no activity on [A-Z][a-z]+day|[A-Z][a-z]+day only as the small hours of [A-Z][a-z]+day night), so there is no /;
function isShutDay(entry) {
  return isRefusal(entry) && /^refuse_peak_\d{4}-\d{2}-\d{2}$/.test(entry.id) && SHUT_DAY_REASON.test(entry.reason);
}

const { KIND_FORECAST_SOURCE, KIND_FORECAST } = require('./kindForecast');

// The card's day labels ('Sat', from toLocaleDateString), as the forecast writes a
// weekday.
const CARD_WEEKDAYS = Object.freeze({
  Sun: 'Sunday', Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday',
});

const CATEGORY_PRIOR = /^rule_engine/;

function kindForecastPeakLabel({ weekday, hour, score, afterMidnight = false }) {
  return `${weekday}${afterMidnight ? ' night' : ''} projects busiest around ${hour12(hour)}, at ${score} on our 0 to 100 index, in ${KIND_FORECAST}.`;
}

const FITTING_SCANS = new Set(['hours', 'kind']);

/** True for a card Roost may read: drawn, dated, and read on hours the venue keeps. */
function readableCard(intel) {
  return Boolean(intel) && typeof intel === 'object' && intel.available === true
    && FITTING_SCANS.has(intel.scanFrom)
    && typeof intel.generatedAt === 'string' && intel.generatedAt !== '';
}

const isCategoryPrior = (d) => typeof d.method === 'string' && CATEGORY_PRIOR.test(d.method);

// One day of the card ({ date, weekday, peakScore, peakHour, method }) with its
// hour read, or null for a day the card draws as a dash, which has nothing to
// say here either.
function cardDay(d, readHour) {
  if (!d || typeof d !== 'object') return null;
  const date = typeof d.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.date) ? d.date : null;
  const score = typeof d.peakScore === 'number' && Number.isFinite(d.peakScore) ? d.peakScore : null;
  const hour = readHour(d.peakHour);
  if (!date || score === null || !Number.isInteger(hour)) return null;
  return { d, date, score, hour };
}

function kindForecastFact({ d, date, score, hour }, asOf) {
  const weekday = CARD_WEEKDAYS[d.weekday] || WEEKDAY_NAMES[new Date(`${date}T12:00:00Z`).getUTCDay()];
  const afterMidnight = d.afterMidnight === true;
  return makeFact({
    id: `typical_peak_${date}`,
    value: {
      date, weekday, peakHour: hour, peakScore: score,
      ...(afterMidnight ? { afterMidnight: true } : {}),
    },
    source: KIND_FORECAST_SOURCE,
    asOf,
    predictionMethod: d.method,
    unit: '0-100 index',
    // Whose forecast it is is said once, in the label, and the sources line attributes
    // it; the phrasing model reads the source itself (advisorPrompt, category_pattern).
    ...(afterMidnight ? { note: afterMidnightNote(weekday) } : {}),
    label: kindForecastPeakLabel({ weekday, hour, score, afterMidnight }),
  });
}

// The dashboard's own reader of its hour labels, unless a caller hands one in.
const cardHourReader = (hourOf) => (typeof hourOf === 'function' ? hourOf : require('../routes/venueDashboard').hourOfLabel);

/** `hourOf` reads the card's hour labels ("9 PM"). */
function projectionFacts(intel, { hourOf = null } = {}) {
  if (!readableCard(intel) || !Array.isArray(intel.week)) return [];
  const readHour = cardHourReader(hourOf);
  const days = intel.week.map((d) => cardDay(d, readHour)).filter(Boolean);
  if (!days.length) return [];
  if (!days.every(({ d }) => isCategoryPrior(d))) return [];
  return days.map((day) => kindForecastFact(day, intel.generatedAt));
}

/** refused a venue with no crowd history while the dashboard drew today's peak above it. */
function todayProjectionFacts(intel, { hourOf = null } = {}) {
  if (!readableCard(intel) || !intel.today) return [];
  const readHour = cardHourReader(hourOf);
  const today = cardDay(intel.today, readHour);
  if (!today || !isCategoryPrior(today.d)) return [];
  const week = (Array.isArray(intel.week) ? intel.week : []).map((d) => cardDay(d, readHour)).filter(Boolean);
  if (!week.every(({ d }) => isCategoryPrior(d))) return [];
  return [kindForecastFact(today, intel.generatedAt)];
}

// The dashboard's card for a venue with no crowd history, or null when there is none to
// read (not linked and verified, the lookup failed, the Places budget said no). Read once
// per venue context (a request, or one email), so its builders share one lookup, failed or not.
const CARD_MEMO = '__dashboardCardRead';
function readCard(ctx, userId) {
  if (!ctx || typeof ctx !== 'object') return readCardNow(ctx, userId);
  if (!ctx[CARD_MEMO]) {
    try {
      Object.defineProperty(ctx, CARD_MEMO, {
        value: readCardNow(ctx, userId), enumerable: false, writable: false, configurable: true,
      });
    } catch {
      return readCardNow(ctx, userId);
    }
  }
  return ctx[CARD_MEMO];
}

async function readCardNow(ctx, userId) {
  const p = ctx && ctx.profile;
  if (!p || !p.google_place_id || !p.verified) return null;
  try {
    const dashboard = require('../routes/venueDashboard');
    if (typeof dashboard.venueIntelligence !== 'function') return null;
    const intel = await dashboard.venueIntelligence(p, userId);
    return intel && typeof intel === 'object' ? { intel, hourOf: dashboard.hourOfLabel } : null;
  } catch (err) {
    console.warn('advisorFacts: the dashboard week ahead could not be read:', err.message);
    return null;
  }
}

async function buildWeekProjection(ctx, { userId } = {}) {
  const card = await readCard(ctx, userId);
  return card ? projectionFacts(card.intel, { hourOf: card.hourOf }) : [];
}

/**
 * Today on that card, as one fact, or [] when there is nothing to read
 * (todayProjectionFacts).
 */
async function buildTodayProjection(ctx, { userId } = {}) {
  const card = await readCard(ctx, userId);
  return card ? todayProjectionFacts(card.intel, { hourOf: card.hourOf }) : [];
}

/** The venue's own today on the card ('YYYY-MM-DD'), or null. */
function cardTodayDate(intel) {
  const date = intel && intel.today && intel.today.date;
  return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
}

/** The dates the card's listed hours have the venue closed, today's first. */
function cardClosedDates(intel) {
  if (!intel || typeof intel !== 'object') return [];
  return [intel.today, ...(Array.isArray(intel.week) ? intel.week : [])]
    .filter((d) => d && d.closed === true && typeof d.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.date))
    .map((d) => d.date);
}

async function buildCardProjection(ctx, { userId } = {}) {
  const card = await readCard(ctx, userId);
  if (!card) return { week: [], today: [], date: null, closed: [], nightInProgress: false, smallHours: false, asOf: null };
  const readable = readableCard(card.intel);
  return {
    week: projectionFacts(card.intel, { hourOf: card.hourOf }),
    today: todayProjectionFacts(card.intel, { hourOf: card.hourOf }),
    date: cardTodayDate(card.intel),
    closed: readable ? cardClosedDates(card.intel) : [],
    nightInProgress: Boolean(readable && card.intel.today && card.intel.today.nightInProgress === true),
    smallHours: Boolean(card.intel.today && card.intel.today.smallHours === true),
    asOf: readable ? card.intel.generatedAt : null,
  };
}

const WEEKEND_CLOSED_ID = 'weekend_closed';
const NEXT_WEEKEND_NOTE = 'This day is in next weekend, not this one.';

/** A day of next weekend, as a block carries it. */
function nextWeekendDay(fact) {
  return { ...fact, note: [fact.note, NEXT_WEEKEND_NOTE].filter(Boolean).join(' ') };
}

// The other side of a question that names two ("Will this weekend be busier than
// Thursday?", "How does this weekend compare to next weekend?").
const BESIDE_ANSWER_NOTE = 'The question sets this day beside the days it asks about; it is not ranked with them.';
function besideAnswer(fact) {
  return { ...fact, note: [fact.note, BESIDE_ANSWER_NOTE].filter(Boolean).join(' ') };
}
function isBesideAnswer(fact) {
  return Boolean(fact) && typeof fact.note === 'string' && fact.note.includes(BESIDE_ANSWER_NOTE);
}

/** True for a day marked as next weekend's (nextWeekendDay). */
function isNextWeekendDay(fact) {
  return Boolean(fact) && typeof fact.note === 'string' && fact.note.includes(NEXT_WEEKEND_NOTE);
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A weekend's first and last dates in words: "Nov 13 to 15", or "Oct 30 to Nov 1". */
function weekendRangeWords(from, through) {
  const [fy, fm, fd] = String(from).split('-').map(Number);
  const [ty, tm, td] = String(through).split('-').map(Number);
  return fy === ty && fm === tm
    ? `${MONTH_SHORT[fm - 1]} ${fd} to ${td}`
    : `${MONTH_SHORT[fm - 1]} ${fd} to ${MONTH_SHORT[tm - 1]} ${td}`;
}

/** A day of the coming weekend (`range`, weekendRangeWords), asked about as next weekend. */
function comingWeekendDay(fact, range) {
  return {
    ...fact,
    note: [fact.note, `This day is in the coming weekend, ${range}, the weekend the question calls next weekend.`].filter(Boolean).join(' '),
    comingWeekend: range,
  };
}

/** True for a day marked as the coming weekend's (comingWeekendDay). */
function isComingWeekendDay(fact) {
  return Boolean(fact) && typeof fact.comingWeekend === 'string' && fact.comingWeekend.length > 0;
}

const joinDays = (days) => (days.length < 3 ? days.join(' and ') : `${days.slice(0, -1).join(', ')} and ${days[days.length - 1]}`);

// Who says the venue is shut, in its own words: the listing's hours on the
// card, or the venue's own curve.
const shutWho = (listing) => (listing ? 'Your Google listing has you closed' : "Your Google profile's curve shows no activity");

/** The fact that a weekend has nothing open. */
function weekendClosedFact({ listing, scope, todayIn = false, afterTonight = false, weekdays = [], range = null, from, through, asOf }) {
  let when = 'this weekend';
  if (scope === 'next') when = `on ${joinDays(weekdays)} next weekend`;
  else if (scope === 'coming') when = range ? `over the coming weekend, ${range}` : 'over the coming weekend';
  else if (scope === 'days') {
    when = [todayIn ? (afterTonight ? 'after tonight' : 'today') : null, weekdays.length ? `on ${joinDays(weekdays)}` : null]
      .filter(Boolean).join(' and ');
  }
  else if (todayIn) when = afterTonight ? 'for the rest of this weekend after tonight' : 'for the rest of this weekend';
  return makeFact({
    id: WEEKEND_CLOSED_ID,
    value: { fromDate: from, throughDate: through },
    source: listing ? 'google_listing' : 'google_baseline',
    asOf,
    label: `${shutWho(listing)} ${when}.`,
  });
}

const TODAY_CLOSED_ID = 'today_closed';

/** The fact that the venue is shut today, on `date`, by its listing or its own curve. */
function todayClosedFact({ listing, date, asOf, afterTonight = false }) {
  return makeFact({
    id: TODAY_CLOSED_ID,
    value: { date },
    source: listing ? 'google_listing' : 'google_baseline',
    asOf,
    label: `${shutWho(listing)} ${afterTonight ? 'after tonight' : 'today'}.`,
  });
}

// The forecast holds seven days from today, so on a Saturday it holds next Friday and not
// next Saturday or Sunday, and on a Sunday next Friday and Saturday.
const PAST_FORECAST_ID = 'next_weekend_past_forecast';

function pastForecastFact({ card, weekdays, from, through, asOf, day = null }) {
  return makeFact({
    id: PAST_FORECAST_ID,
    value: { fromDate: from, throughDate: through },
    source: card ? KIND_FORECAST_SOURCE : 'model_holdout',
    asOf,
    label: `${day || `Next ${joinDays(weekdays)}`} ${weekdays.length > 1 ? 'are' : 'is'} past the seven days the forecast covers.`,
  });
}

// A day of the week ahead said by another name than its weekday. At 12:30 AM on a Saturday the night
// still running is
// Friday's and next Friday is in the seven days, so an answer that holds both
// says "tonight" of the one and "next Friday" of the other (routes/advisor.js
// sayApart): `sayAs` is the name the template says it by, the label leads with
// it, and the note says it to the phrasing model.
const LEADING_WEEKDAY = /^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)(?: night)?\b/;
function saidAs(fact, name) {
  const v = fact.value || {};
  const said = name === 'tonight' || v.afterMidnight !== true ? name : `${name} night`;
  const lead = `${said.charAt(0).toUpperCase()}${said.slice(1)}`;
  const told = name === 'tonight' ? 'This is tonight, the night still running.' : `This is ${said}, a week after tonight.`;
  return {
    ...fact,
    sayAs: said,
    ...(typeof fact.label === 'string' ? { label: fact.label.replace(LEADING_WEEKDAY, lead) } : {}),
    note: [fact.note, String(fact.note || '').includes(told) ? null : told].filter(Boolean).join(' '),
  };
}

// A day past the week ahead is said to be, with when it comes into the forecast. This week's day of
// the same name never stands in for it.
function dayPastForecastRefusal({ day, comesIn = null }) {
  return makeRefusal({
    id: 'refuse_day_past_forecast',
    reason: `${day} is past the seven days the forecast covers.`,
    whatWouldUnlock: comesIn ? `It comes into them ${comesIn}.` : 'It comes into them six days before it.',
  });
}

// Our listings cannot see a campus or a hospital at all, and the owner is the only party
// who ever told us one is there.
function ownerStreetContext(ctx, now) {
  const out = [];
  const anchors = Array.isArray(ctx.profile.anchor_types) ? ctx.profile.anchor_types : [];
  const asOf = intakeAsOf(ctx.profile);

  if (anchors.length) {
    out.push(makeFact({
      id: 'intake_anchor_types',
      value: anchors,
      source: 'intake',
      asOf,
      label: `You told us what is next to you: ${anchorWords(anchors)}.`,
    }));
    // The honest limit of the events card, computed from what the owner told us.
    const unlisted = anchors.filter((t) => !TICKETED_ANCHORS.has(t));
    if (unlisted.length) {
      out.push(makeFact({
        id: 'anchors_our_listings_miss',
        value: { yourAnchors: anchors, notCoveredByListings: unlisted },
        source: 'arithmetic',
        from: ['intake_anchor_types'],
        asOf: now.toISOString(),
        label: `Our event listings cover ticketed events, so ${anchorWords(unlisted)} will not appear on this card whatever is happening there. You told us that is next to you, and we cannot watch it.`,
      }));
    }
  }

  const note = ownerProse(ctx.profile.anchor_note, OWNER_TEXT_MAX.anchor_note, {
    promptId: 'prompt_anchor_note',
    promptReason: 'You have not told us what sits around your venue.',
    promptUnlock: 'Name it in venue settings and it reads back here, beside the events we can list and the ones we cannot.',
  });
  if (note.text) {
    out.push(makeFact({
      id: 'intake_anchor_note',
      value: note.text,
      source: 'intake',
      asOf,
      textOnly: true,
      label: `On what is around you, you told us: "${note.text}"`,
      note: 'The owner\'s own words about their own street. We do not verify it and nothing we hold measures it.',
    }));
  } else if (anchors.length === 0 || note.refusal.id !== 'prompt_anchor_note') {
    // Only PROMPT when the whole subject is blank: an owner who picked anchor types and
    // skipped the sentence has answered the question.
    out.push(note.refusal);
  }
  return out;
}

// The team names joined the way the card's chip joins them.
function teamList(teams) {
  if (teams.length === 1) return teams[0];
  return `${teams.slice(0, -1).join(', ')} and ${teams[teams.length - 1]}`;
}

// Tonight's game night as facts: one, or none.
async function gameNightFacts(lat, lng, now) {
  let game = null;
  try {
    game = await gameNights.gameNightFor(lat, lng, now);
  } catch { game = null; }
  if (!game || !Array.isArray(game.teams) || game.teams.length === 0) return [];
  const teams = game.teams.map((t) => externalText(t, { max: 24 })).filter(Boolean);
  if (!teams.length) return [];
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(now);
  // A home game is named only as close as the card names one.
  const near = game.homeGame && Number.isFinite(Number(game.homeGame.distanceKm))
    && Number(game.homeGame.distanceKm) <= gameNights.HOME_NEAR_KM ? game.homeGame : null;
  const homeTeam = near ? externalText(near.team, { max: 24 }) : null;
  const arena = near ? externalText(near.venueName) : null;
  const home = near && homeTeam ? { team: homeTeam, venueName: arena || null, distanceKm: Number(near.distanceKm) } : null;
  return [makeFact({
    id: `game_night_${date}`,
    value: { date, teams, homeGame: home },
    source: 'events',
    asOf: now.toISOString(),
    note: 'A game on the schedule, nothing more. We measured no crowd effect from games at the venues we track, so we never say a game will fill or empty your room.',
    label: home
      ? `Tonight: ${home.team} home game${home.venueName ? ` at ${home.venueName}` : ''}, about ${home.distanceKm} km from you.`
      : `Tonight: ${teamList(teams)} play.`,
  })];
}

// ─── Card 2: Around you this week ────────────────────────────────────────────
// The hour the street is checked at on a day the venue's own curve names none.
const EVENT_PROBE_FALLBACK_HOUR = 19;
async function buildAroundYou(ctx, { now = new Date(), userId, fromListing = true } = {}) {
  const m = ctx.mlVenue;
  // The owner's own account of their street is built FIRST and returned on both paths.
  const street = ownerStreetContext(ctx, now);
  const spot = await venuePosition(ctx, userId, { fromListing });
  if (!spot) {
    return [...street, makeRefusal({
      id: 'refuse_no_location',
      reason: 'We could not place this venue on the map just now, so we cannot look up events or weather around it.',
      whatWouldUnlock: 'Your Google listing answering again. This is usually transient and nothing on your side is missing.',
    })];
  }
  const lat = spot.latitude;
  const lng = spot.longitude;
  // A venue outside the corpus keeps time by the zone its listing named.
  const offset = tzOffsetMinutes(m ? m.timezone : venueTimeZone(ctx), now);
  const out = [];

  // Probe each day at the venue's OWN busiest curve hour, so a brunch spot checks the
  // street mid-morning and a club checks it at night.
  let probeHourByDay = Array.from({ length: 7 }, () => null);
  try {
    // Card 1 has normally read this venue's curve already in this request, so
    // ctx answers from the memo instead of reading the week a second time.
    probeHourByDay = busiestHourByDay(await fetchBaselineCurve(ctx.profile.google_place_id, ctx));
  } catch { /* no curve is fine; the fallback hour covers it */ }
  const ownHours = probeHourByDay.some((h) => h != null);

  // Events, one probe per day.
  if (!process.env.TICKETMASTER_API_KEY) {
    out.push(makeRefusal({
      id: 'refuse_events_unavailable',
      reason: 'Event listings are not available right now.',
      whatWouldUnlock: 'The events feed coming back on our side.',
    }));
  } else {
    // The venue's local calendar, walked from its own midnight.
    const shifted = offset != null ? new Date(now.getTime() + offset * 60000) : new Date(now);
    const y = offset != null ? shifted.getUTCFullYear() : shifted.getFullYear();
    const mo = offset != null ? shifted.getUTCMonth() : shifted.getMonth();
    const da = offset != null ? shifted.getUTCDate() : shifted.getDate();
    let sawEvent = false;
    // Days the listing feed did not answer for. A fact of ours may only
    // describe days it did.
    let unansweredDays = 0;
    for (let d = 0; d <= 6; d++) {
      const dayForDow = offset != null ? new Date(Date.UTC(y, mo, da + d)) : new Date(y, mo, da + d);
      const dow = offset != null ? dayForDow.getUTCDay() : dayForDow.getDay();
      const probeHour = probeHourByDay[dow] != null ? probeHourByDay[dow] : EVENT_PROBE_FALLBACK_HOUR;
      // The probe hour on the venue's wall clock, expressed as a true instant.
      const instant = offset != null
        ? new Date(Date.UTC(y, mo, da + d, probeHour, 0) - offset * 60000)
        : new Date(y, mo, da + d, probeHour, 0);
      let ev = null;
      try {
        ev = await mlPredictor._internals.getNearbyEvents(lat, lng, instant, userId);
      } catch { ev = null; }
      // getNearbyEvents answers `hasEvent: false` when Ticketmaster listed nothing AND
      // when the budget refused the call, the vendor errored, or the request timed out.
      if (!ev || ev.observed !== true) { unansweredDays++; continue; }
      if (!ev.hasEvent) continue;
      const dist = Number(ev.nearestDistance);
      if (!Number.isFinite(dist) || dist > EVENT_RADIUS_KM) continue;
      sawEvent = true;
      const evDate = dayForDow.toISOString().slice(0, 10);
      const weekday = WEEKDAY_NAMES[dow];
      const distRounded = Math.round(dist * 10) / 10;
      // The vendor's title, made safe to print and safe to put in a prompt.
      const evName = externalText(ev.nearestName);
      out.push(makeFact({
        id: `event_${evDate}`,
        value: {
          date: evDate, weekday,
          name: evName || 'Listed event',
          distanceKm: distRounded,
          type: externalText(ev.nearestType, { max: 24 }),
        },
        source: 'events',
        asOf: now.toISOString(),
        note: 'A ticketed listing near you. Whether an event night feeds your room or drains it is not something we can measure yet.',
        label: `${weekday}: a listed event about ${distRounded} km away, ${evName || 'unnamed listing'}.`,
      }));
    }
    if (unansweredDays > 0) {
      out.push(makeRefusal({
        id: 'refuse_events_unavailable',
        reason: unansweredDays === 7
          ? 'The event listings did not answer for any of the next 7 days, so we cannot tell you what is on near you.'
          : `The event listings did not answer for ${unansweredDays} of the next 7 days, so we cannot say the week is clear.`,
        whatWouldUnlock: 'The listings feed answering again. This is usually transient and nothing on your side is missing.',
      }));
    } else if (!sawEvent) {
      // The refusal path above already refuses to summarise days nobody asked about; this
      // is the same rule applied to the hours.
      out.push(makeFact({
        id: 'no_listed_events',
        value: {
          listedEventsWithinRadius: 0,
          radiusKm: EVENT_RADIUS_KM,
          windowDays: 7,
          probesPerDay: 1,
        },
        source: 'events',
        asOf: now.toISOString(),
        label: ownHours
          ? 'No big listed events within about a kilometer around your busiest hour on any of the next 7 days. We check one hour a day, the hour your own room is busiest, and only ticketed listings. A show at another time of day would not appear here.'
          : `No big listed events within about a kilometer around ${spokenClock(EVENT_PROBE_FALLBACK_HOUR)} on any of the next 7 days. We check one hour a day and only ticketed listings. A show at another time of day would not appear here.`,
      }));
    }
  }

  // Tonight's game, as a schedule fact (services/gameNights.js, the card's own line).
  out.push(...(await gameNightFacts(lat, lng, now)));

  out.push(...street);

  // The weekend weather line: Friday, Saturday, Sunday from the daily forecast.
  const forecast = await weatherService.getForecast(lat, lng, { userId }).catch(() => null);
  if (!forecast || !Array.isArray(forecast)) {
    out.push(makeRefusal({
      id: 'refuse_weather_unavailable',
      reason: 'The weather outlook is not available right now.',
      whatWouldUnlock: 'The weather feed answering again. This is usually transient.',
    }));
  } else {
    for (const entry of forecast) {
      if (!entry || typeof entry.date !== 'string') continue;
      const dow = new Date(`${entry.date}T12:00:00Z`).getUTCDay();
      if (dow !== 5 && dow !== 6 && dow !== 0) continue;
      const weekday = WEEKDAY_NAMES[dow];
      const temp = entry.temp != null && Number.isFinite(Number(entry.temp)) ? Math.round(Number(entry.temp)) : null;
      // The weather vendor's phrase, same treatment as the event title.
      const conditions = externalText(entry.conditions, { max: 40 });
      out.push(makeFact({
        id: `weather_${entry.date}`,
        value: { date: entry.date, weekday, conditions, middayTempF: temp },
        source: 'weather',
        asOf: now.toISOString(),
        note: 'Context only. Weather is never offered as the explanation of a number.',
        label: temp != null
          ? `${weekday} ${shortDate(entry.date)}: ${conditions || 'no conditions reported'}, around ${temp} F midday.`
          : `${weekday} ${shortDate(entry.date)}: ${conditions || 'no conditions reported'}.`,
      }));
    }
  }
  return out;
}

// Days are stored lower case; a label prints them as names.
const dayNames = (days) => days.map((d) => `${String(d).charAt(0).toUpperCase()}${String(d).slice(1)}`).join(', ');

// Pure arithmetic over the 030 intake columns and the card-1 forecast.
async function buildListingReadBack(ctx, weekFacts, { now = new Date() } = {}) {
  const p = ctx.profile;
  const asOf = intakeAsOf(p);
  const out = [];
  const facts = Array.isArray(weekFacts) ? weekFacts : [];
  const peakFact = facts.find((f) => !isRefusal(f) && f.id && f.id.startsWith('peak_')) || null;
  const gateReason = corpusGate(p);

  // kitchen_last_order vs projected peak — migration 030's flagship sentence.
  if (p.kitchen_last_order) {
    const kitchenClock = clockTime(p.kitchen_last_order) || p.kitchen_last_order;
    const kitchenFact = makeFact({
      id: 'intake_kitchen_last_order',
      value: p.kitchen_last_order,
      source: 'intake',
      asOf,
      label: `You told us the kitchen takes last orders at ${kitchenClock}.`,
    });
    out.push(kitchenFact);
    if (peakFact) {
      const kitchenHour = Number(String(p.kitchen_last_order).slice(0, 2));
      // And its minutes ('HH:MM', validators/venueIntake.js).
      const kitchenMinutes = kitchenHour * 60 + (Number(String(p.kitchen_last_order).slice(3, 5)) || 0);
      const { peakHour, weekday, date, afterMidnight } = peakFact.value;
      // Roost serves every venue type, so the arithmetic must survive both.
      const comparable = Number.isFinite(kitchenHour) && kitchenHour >= 6 && !(afterMidnight && kitchenHour < 12);
      const peakAtOrAfterLastOrder = comparable ? (peakHour + (afterMidnight ? 24 : 0)) * 60 >= kitchenMinutes : null;
      const whose = `${weekday}${afterMidnight ? ' night' : ''}'s`;
      out.push(makeFact({
        id: 'kitchen_vs_peak',
        // The flag rides along so the phrasing model is not handed the
        // evening's date beside a small-hours clock (advisorPhrasing.flattenFacts).
        value: {
          kitchenLastOrder: p.kitchen_last_order, peakHour, peakDate: date, peakAtOrAfterLastOrder,
          ...(afterMidnight ? { afterMidnight: true } : {}),
        },
        source: 'arithmetic',
        from: [kitchenFact.id, peakFact.id],
        asOf: now.toISOString(),
        label: !comparable
          ? `Your kitchen takes last orders at ${kitchenClock} and ${whose} projected peak lands around ${hour12(peakHour)}. Overnight hours make the order of those two ambiguous, so we state both and stop.`
          : peakAtOrAfterLastOrder
            ? `${whose} projected peak lands around ${hour12(peakHour)}, at or after your last orders at ${kitchenClock}. Two facts, side by side.`
            : `${whose} projected peak lands around ${hour12(peakHour)}, before your last orders at ${kitchenClock}.`,
      }));
    } else if (gateReason) {
      out.push(makeRefusal({
        id: 'refuse_kitchen_vs_peak',
        reason: 'You have told us when the kitchen takes last orders. ' + gateReason.reason,
        whatWouldUnlock: gateReason.whatWouldUnlock,
      }));
    }
  } else {
    out.push(makeRefusal({
      id: 'prompt_kitchen_last_order',
      reason: 'You have not told us when the kitchen takes last orders.',
      whatWouldUnlock: gateReason
        ? 'Add it in venue settings and it shows here.'
        : 'Add it in venue settings and this line reads your kitchen clock against the projected peak.',
    }));
  }

  // owner_busy_nights (the 030 column name) vs the venue's own Google-derived curve.
  const ownerBusyDays = Array.isArray(p.owner_busy_nights) ? p.owner_busy_nights : null;
  if (ownerBusyDays && ownerBusyDays.length) {
    const beliefFact = makeFact({
      id: 'intake_owner_busy_nights',
      value: ownerBusyDays,
      source: 'intake',
      asOf,
      label: `You told us your busy days are ${dayNames(ownerBusyDays)}.`,
    });
    out.push(beliefFact);
    if (!gateReason) {
      // The same curve cards 1 and 2 read, answered from the memo on ctx. `p`
      // is ctx.profile, so this is this venue's own week, not a neighbour's.
      const means = dayMeans(await fetchBaselineCurve(p.google_place_id, ctx));
      if (means.length) {
        const best = Math.max(...means.map((r) => r.mean));
        const curveDays = means
          .filter((r) => best > 0 && r.mean >= 0.85 * best)
          .sort((a, b) => b.mean - a.mean)
          .map((r) => WEEKDAY_NAMES[r.day].toLowerCase());
        // Six of seven is the ceiling because a week with one quiet day is still a week
        // without a peak.
        const flatCurve = curveDays.length >= FLAT_CURVE_MIN_DAYS;
        const curveFact = makeFact({
          id: 'google_baseline_busy_days',
          value: { days: flatCurve ? [] : curveDays, window: 'the venue\'s own operating hours' },
          source: 'google_baseline',
          asOf: CORPUS_AS_OF,
          label: flatCurve
            ? 'No day stands out in your Google curve. Every day of the week sits close to the strongest one, so we name none of them.'
            : `Your Google profile's strongest days, measured spring 2026: ${dayNames(curveDays) || 'none stood out'}.`,
        });
        out.push(curveFact);
        if (!flatCurve) {
          const shared = ownerBusyDays.filter((n) => curveDays.includes(n));
          out.push(makeFact({
            id: 'busy_days_agreement',
            value: { youSaid: ownerBusyDays, curveSays: curveDays, sharedDays: shared },
            source: 'arithmetic',
            from: [beliefFact.id, curveFact.id],
            asOf: now.toISOString(),
            label: shared.length
              ? `You and your Google curve agree on ${dayNames(shared)}.`
              : 'Your busy days and your Google curve\'s strongest days do not line up. Worth a look. We state both and stop there.',
          }));
        }
      }
    } else {
      out.push(makeRefusal({
        id: 'refuse_busy_days_check',
        reason: 'You have told us which days run busiest for you. ' + gateReason.reason,
        whatWouldUnlock: gateReason.whatWouldUnlock,
      }));
    }
  } else {
    out.push(makeRefusal({
      id: 'prompt_owner_busy_days',
      reason: 'You have not told us which days usually run busiest for you.',
      whatWouldUnlock: gateReason
        ? 'Pick them in venue settings and they show here.'
        : 'Pick them in venue settings and this line sets your read of the week beside your Google curve.',
    }));
  }

  // capacity turns the 0-100 index into people — arithmetic on the owner's own
  // number, labelled as such.
  if (p.capacity != null && Number.isFinite(Number(p.capacity))) {
    const capacity = Number(p.capacity);
    const capacityFact = makeFact({
      id: 'intake_capacity',
      value: capacity,
      source: 'intake',
      asOf,
      label: `You told us your capacity is ${capacity}.`,
    });
    out.push(capacityFact);
    if (peakFact) {
      const approxPeople = Math.round((capacity * Number(peakFact.value.peakScore)) / 100);
      out.push(makeFact({
        id: 'capacity_at_projected_peak',
        value: { capacity, peakScore: peakFact.value.peakScore, approxPeople },
        source: 'arithmetic',
        from: [capacityFact.id, peakFact.id],
        asOf: now.toISOString(),
        label: `At your stated capacity of ${capacity}, a reading of ${peakFact.value.peakScore} is roughly ${approxPeople} people. Arithmetic on your own number, not a headcount.`,
      }));
    }
  } else {
    out.push(makeRefusal({
      id: 'prompt_capacity',
      reason: 'You have not told us your capacity.',
      whatWouldUnlock: gateReason
        ? 'Add it in venue settings and it shows here.'
        : 'Add it in venue settings and the 0 to 100 index turns into people.',
    }));
  }

  // event_nights and event_note are one answer to one question ("which days, and what
  // runs on them"), so they are read back as one.
  const eventDays = Array.isArray(p.event_nights) ? p.event_nights : [];
  if (eventDays.length) {
    const eventDaysFact = makeFact({
      id: 'intake_event_nights',
      value: eventDays,
      source: 'intake',
      asOf,
      label: `You told us you run something on ${dayNames(eventDays)}.`,
    });
    out.push(eventDaysFact);
    const strongest = strongestPeak(facts);
    if (strongest) {
      const { weekday, date, afterMidnight } = strongest.value;
      const programmed = eventDays.includes(String(weekday).toLowerCase());
      out.push(makeFact({
        id: 'event_days_vs_peak',
        value: {
          youProgramme: eventDays,
          strongestProjectedDay: weekday,
          strongestProjectedDate: date,
          fallsOnADayYouProgramme: programmed,
          ...(afterMidnight === true ? { afterMidnight: true } : {}),
        },
        source: 'arithmetic',
        from: [eventDaysFact.id, strongest.id],
        asOf: now.toISOString(),
        label: programmed
          ? `The strongest day in this week's forecast is ${weekday}, a day you run something. Two facts, side by side.`
          : `The strongest day in this week's forecast is ${weekday}, which is not a day you run something. We state both and stop there.`,
      }));
    } else if (gateReason) {
      out.push(makeRefusal({
        id: 'refuse_event_days_vs_peak',
        reason: 'You have told us which days you run something. ' + gateReason.reason,
        whatWouldUnlock: gateReason.whatWouldUnlock,
      }));
    }
  }

  const eventNote = ownerProse(p.event_note, OWNER_TEXT_MAX.event_note, {
    promptId: 'prompt_event_note',
    promptReason: 'You have not told us what you run during the week.',
    promptUnlock: 'Name the days and what runs on them in venue settings, and they read back here against the forecast.',
  });
  if (eventNote.text) {
    out.push(makeFact({
      id: 'intake_event_note',
      value: eventNote.text,
      source: 'intake',
      asOf,
      textOnly: true,
      label: eventDays.length
        ? `On those days, you told us: "${eventNote.text}"`
        : `On what you run, you told us: "${eventNote.text}"`,
      note: 'The owner\'s own words about their own calendar. We do not verify it and nothing we hold measures it.',
    }));
  } else if (eventDays.length === 0 || eventNote.refusal.id !== 'prompt_event_note') {
    // An owner who ticked the days and skipped the sentence has answered the question;
    // only a blank subject earns the prompt.
    out.push(eventNote.refusal);
  }

  const quirks = ownerProse(p.quirks, OWNER_TEXT_MAX.quirks, {
    promptId: 'prompt_quirks',
    promptReason: 'You have not told us anything about your room that a stranger would not guess.',
    promptUnlock: 'Add it in venue settings. It is the one thing here our data cannot hold, so it stays beside these numbers as context we cannot measure.',
  });
  if (quirks.text) {
    out.push(makeFact({
      id: 'intake_quirks',
      value: quirks.text,
      source: 'intake',
      asOf,
      textOnly: true,
      label: `On what a stranger would not guess about your room, you told us: "${quirks.text}"`,
      note: 'The owner\'s own words, quoted back. We hold nothing that measures this, and nothing here contradicts or confirms it.',
    }));
  } else {
    out.push(quirks.refusal);
  }

  return out;
}

// Last 7 days of venue_owner_reports beside served_predictions for the same days.
async function buildReadingsVsServed(ctx) {
  const p = ctx.profile;
  const tz = venueTimeZone(ctx);
  const out = [];

  const readings = await pool.query(
    `SELECT (r.created_at AT TIME ZONE $2)::date AS day,
            MAX(r.busy_percent)::int AS peak_reading,
            COUNT(*)::int AS readings
       FROM venue_owner_reports r
       JOIN venue_profiles vp
         ON vp.user_id = r.venue_user_id
        AND vp.google_place_id = r.google_place_id
        AND vp.verified = true
       JOIN users ou ON ou.id = vp.user_id AND ou.is_banned IS NOT TRUE
      WHERE r.google_place_id = $1 AND r.venue_user_id = $3 AND r.retracted = false
        AND r.created_at >= NOW() - INTERVAL '7 days'
      GROUP BY 1 ORDER BY 1 DESC`,
    [p.google_place_id, tz, p.user_id]
  );
  for (const r of readings.rows) {
    const date = toDateStr(r.day);
    out.push(makeFact({
      id: `owner_reading_${date}`,
      value: { date, peakReading: Number(r.peak_reading), readings: Number(r.readings) },
      source: 'owner_report',
      asOf: date,
      label: `Your highest reading on ${shortDate(date)} was ${Number(r.peak_reading)}, from ${Number(r.readings)} ${Number(r.readings) === 1 ? 'reading' : 'readings'}. Your own numbers, read back.`,
    }));
  }
  if (readings.rows.length === 0) {
    out.push(makeRefusal({
      id: 'refuse_no_owner_readings',
      reason: 'No readings from you in the last 7 days.',
      whatWouldUnlock: 'The busy slider on your dashboard. Each reading you post lands here next to what Flock estimated for the same day.',
    }));
  }

  // The place id is deliberately not owned by the caller either.
  const served = await pool.query(
    `SELECT (served_at AT TIME ZONE $2)::date AS day,
            COUNT(*)::int AS serves,
            ROUND(percentile_cont(0.5) WITHIN GROUP (ORDER BY score))::int AS median_score
       FROM served_predictions
      WHERE venue_place_id = $1
        AND served_at >= NOW() - INTERVAL '7 days'
        AND source = 'detail'
      GROUP BY 1 ORDER BY 1 DESC`,
    [p.google_place_id, tz]
  );
  for (const r of served.rows) {
    const date = toDateStr(r.day);
    out.push(makeFact({
      id: `served_${date}`,
      value: { date, serves: Number(r.serves), medianScore: r.median_score != null ? Number(r.median_score) : null },
      source: 'served_prediction',
      asOf: date,
      note: 'What Flock served to people who looked at your venue, not a measurement of your room.',
      label: `On ${shortDate(date)} Flock served ${Number(r.serves)} crowd ${Number(r.serves) === 1 ? 'estimate' : 'estimates'} for your venue, median ${r.median_score != null ? Number(r.median_score) : 'unavailable'} on the 0 to 100 index.`,
    }));
  }
  if (served.rows.length === 0) {
    out.push(makeRefusal({
      id: 'refuse_no_served_predictions',
      reason: 'Nobody was served a crowd estimate for your venue in the last 7 days.',
      whatWouldUnlock: 'This fills in on its own when people view your venue in Flock. Nothing is missing on your side.',
    }));
  }

  return out;
}

// Half A (typicals from the frozen corpus) answers today for any venue with a baseline
// curve.
function buildCohortStanding(ctx, opts) {
  return require('./advisorCohort').buildCohortStanding(ctx, opts);
}
function buildCohortSameNight(ctx, opts) {
  return require('./advisorCohort').buildCohortSameNight(ctx, opts);
}

function buildTableFacts(ctx, opts) {
  return require('./tableInsights').buildTableFacts(ctx, opts);
}

module.exports = {
  // constructors and guards
  makeFact,
  makeRefusal,
  isRefusal,
  HARD_REFUSALS,
  stripOrderingFact,
  corpusGate,
  // context + cards
  getVenueContext,
  venueTimeZone,
  buildWeekAhead,
  isShutDay,
  venueToday,
  // a weekend or a today with nothing open, and next weekend
  WEEKEND_CLOSED_ID,
  TODAY_CLOSED_ID,
  PAST_FORECAST_ID,
  NEXT_WEEKEND_NOTE,
  nextWeekendDay,
  isNextWeekendDay,
  besideAnswer,
  isBesideAnswer,
  weekendClosedFact,
  todayClosedFact,
  pastForecastFact,
  saidAs,
  weekendRangeWords,
  comingWeekendDay,
  isComingWeekendDay,
  dayPastForecastRefusal,
  // a venue with no crowd history: the dashboard's Week Ahead, as facts
  buildWeekProjection,
  buildTodayProjection,
  buildCardProjection,
  projectionFacts,
  todayProjectionFacts,
  kindForecastPeakLabel,
  buildAroundYou,
  buildListingReadBack,
  buildReadingsVsServed,
  buildCohortStanding,
  buildCohortSameNight,
  buildTableFacts,
  // constants + helpers, exported for the standing test
  FACT_SOURCES,
  OWNER_SOURCES,
  CORPUS_AS_OF,
  EVENT_RADIUS_KM,
  tzOffsetMinutes,
  shortDate,
  assertCleanCopy,
  externalText,
  EXTERNAL_TEXT_MAX,
  // owner prose: the fence plus the screen, and the copy the enum reads as
  ownerText,
  ownerProse,
  OWNER_TEXT_MAX,
  ANCHOR_WORDS,
  TICKETED_ANCHORS,
  anchorWords,
  strongestPeak,
  // curve helpers (full-operating-hours scanning; Roost serves any venue type)
  fetchBaselineCurve,
  openHoursByDay,
  busiestHourByDay,
  dayMeans,
  // a night that runs past midnight is one night
  NIGHT_TAIL_LAST_HOUR,
  nightTailHours,
  weekAheadPeakLabel,
  afterMidnightNote,
};

module.exports.__test = { venueForScoring };
