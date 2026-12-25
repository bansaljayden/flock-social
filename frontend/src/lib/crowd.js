// getLabel in backend/services/crowdEngine.js is the canonical copy.

export const crowdLabelFor = (score) => {
  if (!Number.isFinite(score)) return null;
  if (score <= 20) return 'Quiet';
  if (score <= 39) return 'Not Busy';
  if (score <= 69) return 'Steady';
  if (score <= 84) return 'Busy';
  return 'Packed';
};

/** The crowd dial's arc, read off the word above so the two always change together. */
export const crowdArcFor = (score) => {
  const word = crowdLabelFor(score);
  if (!word) return null;
  if (word === 'Packed') return '#F87171';
  if (word === 'Steady' || word === 'Busy') return '#FBBF24';
  return '#4ADE80';
};

const crowdHueFor = (score) => (score > 84 ? 'red' : score > 39 ? 'amber' : 'green');

export const crowdChipFor = (score) => {
  const hue = crowdHueFor(score);
  return { backgroundColor: `var(--accent-${hue}-bg)`, color: `var(--accent-${hue}-text)` };
};

const DIAL_RING = { red: '#EF4444', amber: '#F59E0B', green: '#22C55E' };

/** The 60px dial's ring and the figure inside it (components/venue/AnimatedDial.js). */
export const crowdDialFor = (score) => {
  const hue = crowdHueFor(score);
  return { color: DIAL_RING[hue], ink: `var(--accent-${hue}-text)` };
};

/** "10 PM" is "10p", "9:30 PM" is "9:30p". */
export const compactHourLabel = (hour) => {
  const m = typeof hour === 'string' ? hour.trim().match(/^(\d{1,2}(?::\d{2})?)\s*([AaPp])\.?\s*[Mm]\.?$/) : null;
  return m ? `${m[1]}${m[2].toLowerCase()}` : hour;
};

/** What made a crowd number, when the server says a serving switch changed it (crowdEngine.js
 *  describePublishedArithmetic). Every other response has no such key, and this returns null. */
const NUMBER_SOURCE_PHRASES = {
  venue_pattern_live: "this venue's usual pattern and its readings from the last four weeks",
  venue_pattern: "this venue's usual pattern",
  model_live: "the Flock crowd model and this venue's readings from the last four weeks",
  model_alone: 'the Flock crowd model alone',
  category_typical: 'what is typical for this kind of place at this hour of the week',
};
// "Alone" goes once visitor reports adjusted the number.
const ADJUSTED_BASE_PHRASES = {
  ...NUMBER_SOURCE_PHRASES,
  model_alone: 'the Flock crowd model',
};
const ADJUSTED_SUFFIX = '_adjusted';
// The blend (crowdEngine.buildCalibrationAdjustment) reads verified reports for the same hour of
// the week from the last 28 days. Nothing requires a reporter to be in the room now, so the words
// never say people who are there made the number.
const REPORTS_ADJUSTED_WORDS = 'adjusted by visitor reports from this time of week over the last four weeks';

// The number IS the venue's live reading from that many hours ago, carried forward.
const LIVE_READING_SOURCE = /^live_reading_([1-9]|1[0-2])h$/;
const liveReadingHours = (source) => {
  const m = typeof source === 'string' ? LIVE_READING_SOURCE.exec(source) : null;
  return m ? Number(m[1]) : null;
};
const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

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

const isCategoryTypicalSource = (source) => {
  const parsed = parseSource(source);
  return Boolean(parsed && parsed.base === 'category_typical');
};

// The base it starts from (null when a carried reading replaced it), and whether a live reading
// reached the number.
const SOURCE_PARTS = {
  venue_pattern_live: { base: 'pattern', live: true },
  venue_pattern: { base: 'pattern', live: false },
  model_live: { base: 'model', live: true },
  model_alone: { base: 'model', live: false },
  category_typical: { base: 'category', live: false },
};
// True of every bar when all are typical for this kind of place.
const CATEGORY_HOURS_WORDS = 'what is typical for this kind of place at each hour of the week';
const BASE_PHRASES = {
  pattern: "this venue's usual pattern",
  model: 'the Flock crowd model',
  both: "the Flock crowd model or this venue's usual pattern",
};
const RULE_HOURS_WORDS = 'and in hours not measured here yet, what is typical for a venue like yours';
// For a reader who is not the venue: "like yours" would address a visitor as the owner.
const RULE_HOURS_WORDS_VISITOR = 'and in hours not measured there yet, what is typical for a venue like this one';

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

/** Null for the venue's own estimates. */
export const hourlyTypicalWords = (bars, modelVersion) => {
  const phrase = hourlySourcePhrase(bars);
  if (phrase === null) return modelVersion ? null : 'typical for your category';
  if (phrase === CATEGORY_HOURS_WORDS) return 'typical for your category';
  return /what is typical/.test(phrase) ? 'some hours typical for your category' : null;
};

const DEMO_RULE_ENGINE_NOTE = 'An estimate from typical patterns for this kind of place';
const MODEL_BASES = ['model_holdout', 'model_unverified_axis'];
export const demoNoteLead = (crowdBars, card) => {
  const bars = Array.isArray(crowdBars) ? crowdBars.filter(Boolean) : [];
  if (!bars.length && card?.crowd_locked === true) return null;
  const madeFrom = bars.length
    ? hourlySourcePhrase(bars, { reader: 'visitor' })
    : numberSourcePhrase(card?.number_source);
  // The bars, else the headline, whose provenance the demo sends as confidence_basis.
  const parts = bars.length
    ? bars.map((b) => ({ model: b.predictionMethod === 'ml' }))
    : [{
      // The no-curve fallback carries a source too, and it is no model's.
      model: Boolean(card) && !isCategoryTypicalSource(card.number_source)
        && (parseSource(card.number_source) !== null || MODEL_BASES.includes(card.confidence_basis)),
    }];
  if (madeFrom) return { text: `From ${madeFrom}` };
  if (parts.every((p) => !p.model)) return { text: DEMO_RULE_ENGINE_NOTE };
  // The model's own hours, with the rule engine's named beside them.
  const ruleHours = parts.some((p) => !p.model);
  return { text: ruleHours ? `From the model inside Flock, ${RULE_HOURS_WORDS_VISITOR}` : 'From the model inside Flock' };
};

export const stripRowMethod = (row) => {
  if (!row) return null;
  if (typeof row.peakLiveReadings === 'boolean') return row.peakMethod || null;
  return row.method || null;
};
