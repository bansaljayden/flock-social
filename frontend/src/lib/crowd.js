// The crowd ladder's words. getLabel in backend/services/crowdEngine.js is the canonical copy.

export const crowdLabelFor = (score) => {
  if (!Number.isFinite(score)) return null;
  if (score <= 20) return 'Quiet';
  if (score <= 39) return 'Not Busy';
  if (score <= 69) return 'Steady';
  if (score <= 84) return 'Busy';
  return 'Packed';
};

export default crowdLabelFor;

/**
 * The colour the crowd dial's arc takes, read off the word above rather than cut again.
 *
 * It used to carry its own numbers and turned red at 70, so a Busy 75 drew a
 * red arc in a chat card while every other surface (App.js crowdBandFor, the
 * site, the colour bands in backend/services/crowdEngine.js) draws Busy in
 * amber and keeps red for Packed at 85 and up. Deriving the colour from
 * crowdLabelFor means the arc can only change colour where the word changes,
 * and a re-cut of the ladder moves both at once: Quiet and Not Busy are green,
 * Steady and Busy amber, Packed red.
 */
export const crowdArcFor = (score) => {
  const word = crowdLabelFor(score);
  if (!word) return null;
  if (word === 'Packed') return '#F87171';
  if (word === 'Steady' || word === 'Busy') return '#FBBF24';
  return '#4ADE80';
};

/**
 * An hour as the forecast's bar labels print it: "10 PM" is "10p", "12 AM" is "12a",
 * "9:30 PM" is "9:30p".
 */
export const compactHourLabel = (hour) => {
  const m = typeof hour === 'string' ? hour.trim().match(/^(\d{1,2}(?::\d{2})?)\s*([AaPp])\.?\s*[Mm]\.?$/) : null;
  return m ? `${m[1]}${m[2].toLowerCase()}` : hour;
};

/**
 * What made a crowd number, in words, when the server says a serving switch changed the
 * arithmetic.
 *
 * The server keeps predictionMethod 'ml' for every number the model path
 * answered, including one made from the venue's own weekly pattern plus its
 * recent live readings with no model run at all. Those responses carry
 * `numberSource` (`number_source` on the public demo), named by
 * backend/services/crowdEngine.js describePublishedArithmetic; every other
 * response has no such key, and this returns null so each surface keeps the
 * words it already had.
 */
const NUMBER_SOURCE_PHRASES = {
  venue_pattern_live: "this venue's usual pattern and its readings from the last four weeks",
  venue_pattern: "this venue's usual pattern",
  model_live: "the Flock crowd model and this venue's readings from the last four weeks",
  model_alone: 'the Flock crowd model alone',
  category_typical: 'what is typical for this kind of place at this hour of the week',
};
// The predictionMethod that number carries, the server's
// crowdEngine.NO_CURVE_FALLBACK_METHOD.
export const NO_CURVE_FALLBACK_METHOD = 'rule_engine_category_table';
// The same sources once visitor reports adjusted the number. "Alone" goes:
// the model's number is not alone any more.
const ADJUSTED_BASE_PHRASES = {
  ...NUMBER_SOURCE_PHRASES,
  model_alone: 'the Flock crowd model',
};
const ADJUSTED_SUFFIX = '_adjusted';
// What the adjustment is, and no more. The blend
// (crowdEngine.buildCalibrationAdjustment) reads verified reports filed for
// the same hour of the week, give or take an hour, from the last 28 days
// (routes/crowd.js feedbackWindow and its SELECT). Three "busy" reports from
// last Friday move tonight's number, and nothing requires any reporter to be
// in the room now, so the words say when the reports are from and never that
// people who are there made the number.
export const REPORTS_ADJUSTED_WORDS = 'adjusted by visitor reports from this time of week over the last four weeks';

// 'live_reading_1h', 'live_reading_2h', ...: the number IS the venue's live reading from
// that many hours ago, carried forward at full weight.
const LIVE_READING_SOURCE = /^live_reading_([1-9]|1[0-2])h$/;
const liveReadingHours = (source) => {
  const m = typeof source === 'string' ? LIVE_READING_SOURCE.exec(source) : null;
  return m ? Number(m[1]) : null;
};
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

// { base, adjusted } for a source the server can name, or null.
const parseSource = (source) => {
  if (typeof source !== 'string') return null;
  const adjusted = source.endsWith(ADJUSTED_SUFFIX);
  const base = adjusted ? source.slice(0, -ADJUSTED_SUFFIX.length) : source;
  if (liveReadingHours(base) === null && !hasOwn(NUMBER_SOURCE_PHRASES, base)) return null;
  return { base, adjusted };
};

const readingPhrase = (hours) => `this venue's reading taken ${hours === 1 ? 'an hour' : `${hours} hours`} ago`;

export const numberSourcePhrase = (source) => {
  const parsed = parseSource(source);
  if (!parsed) return null;
  const hours = liveReadingHours(parsed.base);
  if (!parsed.adjusted) {
    return hours !== null ? readingPhrase(hours) : NUMBER_SOURCE_PHRASES[parsed.base];
  }
  const base = hours !== null ? readingPhrase(hours) : ADJUSTED_BASE_PHRASES[parsed.base];
  return `${base}, ${REPORTS_ADJUSTED_WORDS}`;
};

// True when the named source already says visitor reports adjusted the
// number, so a line that adds those words itself does not say them twice.
export const isAdjustedSource = (source) => {
  const parsed = parseSource(source);
  return Boolean(parsed && parsed.adjusted);
};

export const isCategoryTypicalSource = (source) => {
  const parsed = parseSource(source);
  return Boolean(parsed && parsed.base === 'category_typical');
};

/**
 * Every published figure carries confidenceBasis, and a number a serving switch made
 * carries numberSource too.
 */
export const RULE_ENGINE_WORDS = 'what is typical for a venue like this';
export const cardSourceLine = (cd) => {
  if (!cd) return null;
  if (cd.confidenceBasis === 'owner_report') return `From the ${cd.ownerReport?.noun || 'venue'} itself, not a Flock estimate.`;
  const madeFrom = numberSourcePhrase(cd.numberSource);
  const model = cd.predictionMethod === 'ml';
  if (cd.confidenceBasis === 'user_reports') {
    if (madeFrom && isAdjustedSource(cd.numberSource)) return `From ${madeFrom}.`;
    if (madeFrom) return `From ${madeFrom}, ${REPORTS_ADJUSTED_WORDS}.`;
    return model ? `From the crowd model, ${REPORTS_ADJUSTED_WORDS}.` : `From ${RULE_ENGINE_WORDS}, ${REPORTS_ADJUSTED_WORDS}.`;
  }
  if (isCategoryTypicalSource(cd.numberSource)) return `From ${madeFrom}.`;
  if (model) return madeFrom ? `From ${madeFrom}.` : 'From the Flock crowd model.';
  return 'An estimate from typical patterns for this kind of place.';
};

// True when the number is the venue's weekly pattern with no live reading and no model
// run in it (curve_offset with neither an offset nor a reading), adjusted or not.
export const isPatternOnlySource = (source) => {
  const parsed = parseSource(source);
  return Boolean(parsed && parsed.base === 'venue_pattern');
};

// What each source is made of: the base it starts from (null when a carried
// reading replaced it) and whether a live reading reached the number.
const SOURCE_PARTS = {
  venue_pattern_live: { base: 'pattern', live: true },
  venue_pattern: { base: 'pattern', live: false },
  model_live: { base: 'model', live: true },
  model_alone: { base: 'model', live: false },
  // Not measured at this venue at all, like a rule-engine bar.
  category_typical: { base: 'category', live: false },
};
// The chart's words when every bar drawn is typical for this kind of place and
// at least one is the category table's: true of every bar, whatever the reader.
const CATEGORY_HOURS_WORDS = 'what is typical for this kind of place at each hour of the week';
const BASE_PHRASES = {
  pattern: "this venue's usual pattern",
  model: 'the Flock crowd model',
  both: "the Flock crowd model or this venue's usual pattern",
};
const RULE_HOURS_WORDS = 'and in hours not measured here yet, what is typical for a venue like yours';
// The same words for a reader who is not the venue (the public demo): "like
// yours" would address a visitor as the owner.
const RULE_HOURS_WORDS_VISITOR = 'and in hours not measured there yet, what is typical for a venue like this one';

/** The words for an hourly chart, from the bars actually drawn. */
export const hourlySourcePhrase = (bars, { reader = 'owner' } = {}) => {
  const ruleWords = reader === 'visitor' ? RULE_HOURS_WORDS_VISITOR : RULE_HOURS_WORDS;
  if (!Array.isArray(bars)) return null;
  const drawn = bars.filter(Boolean);
  const sourceOf = (b) => (parseSource(b.numberSource) ? b.numberSource : null);
  if (!drawn.some(sourceOf)) return null;

  const parts = drawn.map((b) => {
    const s = sourceOf(b);
    const flag = typeof b.liveReadings === 'boolean' ? b.liveReadings : null;
    if (s) {
      const known = SOURCE_PARTS[parseSource(s).base] || { base: null, live: true };
      return { source: s, base: known.base, live: flag === null ? known.live : flag };
    }
    if (b.predictionMethod === 'ml') return { source: null, base: 'model', live: flag === true };
    return { source: null, base: 'rule', live: false };
  });
  const measured = parts.filter((p) => p.base !== 'rule' && p.base !== 'category');
  if (measured.length === 0) return CATEGORY_HOURS_WORDS;
  const ruleHours = measured.length < parts.length;
  const withRule = (phrase) => (ruleHours ? `${phrase}, ${ruleWords}` : phrase);

  const distinct = new Set(measured.map((p) => p.source));
  if (distinct.size === 1 && measured[0].source) return withRule(numberSourcePhrase(measured[0].source));

  const bases = new Set(measured.map((p) => p.base).filter(Boolean));
  const live = measured.filter((p) => p.live).length;
  if (bases.size === 0) return withRule("this venue's readings taken in earlier hours");
  const base = bases.size > 1 ? BASE_PHRASES.both : BASE_PHRASES[[...bases][0]];
  if (live === measured.length) return withRule(`${base} and this venue's readings from the last four weeks`);
  if (live > 0) return withRule(`${base}, with this venue's readings from the last four weeks in some hours`);
  return withRule(base);
};

export const hourlyTypicalOnly = (bars) => hourlySourcePhrase(bars) === CATEGORY_HOURS_WORDS;

/** The note under the public demo's chart, without its "updated" tail. */
export const DEMO_RULE_ENGINE_NOTE = 'An estimate from typical patterns for this kind of place';
const MODEL_BASES = ['model_holdout', 'model_unverified_axis'];
export const demoNoteLead = (crowdBars, card) => {
  const bars = Array.isArray(crowdBars) ? crowdBars.filter(Boolean) : [];
  if (!bars.length && card?.crowd_locked === true) return null;
  const madeFrom = bars.length
    ? hourlySourcePhrase(bars, { reader: 'visitor' })
    : numberSourcePhrase(card?.number_source);
  // What made each number the note describes: the bars, else the headline, whose
  // provenance the demo sends as confidence_basis.
  const parts = bars.length
    ? bars.map((b) => ({ model: b.predictionMethod === 'ml' }))
    : [{
      // A number that is what is typical for this kind of place (the no-curve
      // fallback) carries a source too, and it is no model's and no reading's.
      model: Boolean(card) && !isCategoryTypicalSource(card.number_source)
        && (parseSource(card.number_source) !== null || MODEL_BASES.includes(card.confidence_basis)),
    }];
  if (madeFrom) return { text: `From ${madeFrom}` };
  if (parts.every((p) => !p.model)) return { text: DEMO_RULE_ENGINE_NOTE };
  // Both switches off: the model's own hours, with the rule engine's named
  // beside them the way the captions above name them.
  const ruleHours = parts.some((p) => !p.model);
  return { text: ruleHours ? `From the model inside Flock, ${RULE_HOURS_WORDS_VISITOR}` : 'From the model inside Flock' };
};

/**
 * The words for a row of OTHER venues' numbers, one bar per venue (the venue dashboard's
 * strip of evening peaks nearby).
 */
const CATEGORY_WORDS = "what is typical for each venue's category";
const CATEGORY_SOME_WORDS = 'or what is typical for the category where a row says so';
export const peersSourcePhrase = (bars) => {
  if (!Array.isArray(bars)) return null;
  const drawn = bars.filter((b) => b && b.predictionMethod === 'ml');
  const ruleRows = bars.some((b) => b && typeof b.predictionMethod === 'string' && b.predictionMethod !== 'ml');
  if (!drawn.some((b) => parseSource(b.numberSource))) {
    if (!ruleRows) return null;
    if (drawn.length === 0) return CATEGORY_WORDS;
  }
  const phrase = modelPeersPhrase(drawn);
  return ruleRows ? `${phrase}, ${CATEGORY_SOME_WORDS}` : phrase;
};

// The words for the model-path bars alone (at least one).
const modelPeersPhrase = (drawn) => {
  const bases = new Set();
  let readings = 0;
  let measured = 0;
  let live = 0;
  for (const b of drawn) {
    const parsed = parseSource(b.numberSource);
    if (parsed && liveReadingHours(parsed.base) !== null) { readings += 1; continue; }
    const known = parsed ? SOURCE_PARTS[parsed.base] : { base: 'model', live: false };
    const flag = typeof b.liveReadings === 'boolean' ? b.liveReadings : known.live;
    bases.add(known.base);
    measured += 1;
    if (flag) live += 1;
  }

  const words = [];
  if (bases.has('pattern')) words.push("each venue's usual pattern");
  if (bases.has('model')) words.push('the Flock crowd model');
  let phrase = words.join(' or ');
  if (measured > 0 && live === measured) phrase += ' and readings from the last four weeks';
  else if (live > 0) phrase += ', with readings from the last four weeks for some venues';
  if (readings > 0) {
    phrase = phrase ? `${phrase}, or a reading taken in an earlier hour` : 'readings taken in earlier hours';
  }
  return phrase;
};

/** What made the number a strip row draws, for its "typical for its category" label. */
export const stripRowMethod = (row) => {
  if (!row) return null;
  if (typeof row.peakLiveReadings === 'boolean') return row.peakMethod || null;
  return row.method || null;
};

// The strip's rows as bars for peersSourcePhrase: only rows that say what made their
// peak, which is every row while a switch is on and none with both off.
export const stripPeakBars = (rows) => (Array.isArray(rows) ? rows : [])
  .filter((v) => v && typeof v.peakLiveReadings === 'boolean')
  .map((v) => ({ predictionMethod: v.peakMethod, numberSource: v.peakNumberSource, liveReadings: v.peakLiveReadings }));
