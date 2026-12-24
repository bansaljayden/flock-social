const fs = require('fs');
const path = require('path');
const {
  numberSourcePhrase, hourlySourcePhrase, stripRowMethod, demoNoteLead, hourlyTypicalOnly,
} = require('../lib/crowd');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n');

test('each value the server names has plain words, and anything else has none', () => {
  expect(numberSourcePhrase('venue_pattern_live')).toBe("this venue's usual pattern and its readings from the last four weeks");
  expect(numberSourcePhrase('venue_pattern')).toBe("this venue's usual pattern");
  expect(numberSourcePhrase('model_live')).toBe("the Flock crowd model and this venue's readings from the last four weeks");
  expect(numberSourcePhrase('model_alone')).toBe('the Flock crowd model alone');
  for (const v of [undefined, null, '', 'ml', 'model', 'curve_offset', 'toString', '__proto__',
    'live_reading', 'live_reading_0h', 'live_reading_13h', 'live_reading_1', 'xlive_reading_1h']) {
    expect(numberSourcePhrase(v)).toBeNull();
  }
});

test('a number that is a carried reading says so, with its age, and does not call itself live', () => {
  expect(numberSourcePhrase('live_reading_1h')).toBe("this venue's reading taken an hour ago");
  expect(numberSourcePhrase('live_reading_2h')).toBe("this venue's reading taken 2 hours ago");
  expect(numberSourcePhrase('live_reading_12h')).toBe("this venue's reading taken 12 hours ago");
  // An hour-old reading beside the word live is the claim a recording caught. The age is the honest
  // half, so it is the half that is said.
  for (const v of ['live_reading_1h', 'live_reading_3h', 'live_reading_1h_adjusted']) {
    expect(numberSourcePhrase(v)).not.toMatch(/\blive\b/i);
  }
});

test('a number visitor reports adjusted is never worded as the reading itself, nor as people there now', () => {
  // A reading of 20 blended to 35 by verified reporters.
  expect(numberSourcePhrase('live_reading_1h_adjusted'))
    .toBe("this venue's reading taken an hour ago, adjusted by visitor reports from this time of week over the last four weeks");
  expect(numberSourcePhrase('live_reading_3h_adjusted'))
    .toBe("this venue's reading taken 3 hours ago, adjusted by visitor reports from this time of week over the last four weeks");
  expect(numberSourcePhrase('venue_pattern_live_adjusted'))
    .toBe("this venue's usual pattern and its readings from the last four weeks, adjusted by visitor reports from this time of week over the last four weeks");
  expect(numberSourcePhrase('venue_pattern_adjusted')).toBe("this venue's usual pattern, adjusted by visitor reports from this time of week over the last four weeks");
  expect(numberSourcePhrase('model_live_adjusted'))
    .toBe("the Flock crowd model and this venue's readings from the last four weeks, adjusted by visitor reports from this time of week over the last four weeks");
  // Not "alone" once visitor reports moved it.
  expect(numberSourcePhrase('model_alone_adjusted')).toBe('the Flock crowd model, adjusted by visitor reports from this time of week over the last four weeks');
  for (const v of ['_adjusted', 'ml_adjusted', 'live_reading_13h_adjusted', 'live_reading_1h_adjusted_adjusted', 'toString_adjusted']) {
    expect(numberSourcePhrase(v)).toBeNull();
  }
});

// A number they moved can rest on readings weeks old, so the words say how far back the
// readings reach and never call them recent.
test('the four-week readings are said to be from the offset window, never recent and never live', () => {
  const predictor = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'backend', 'services', 'mlPredictor.js'), 'utf8');
  expect(predictor).toMatch(/const OFFSET_WINDOW_HOURS = 28 \* 24;/);
  const on = (numberSource, liveReadings) => ({ predictionMethod: 'ml', numberSource, liveReadings });
  const phrases = [
    numberSourcePhrase('venue_pattern_live'),
    numberSourcePhrase('model_live'),
    numberSourcePhrase('model_live_adjusted'),
    hourlySourcePhrase([on('model_live', true), on('model_alone', false)]),
    demoNoteLead([on('model_live', true)], {}).text,
  ];
  for (const phrase of phrases) {
    expect(phrase).toMatch(/readings from the last four weeks/);
    expect(phrase).not.toMatch(/\brecent\b/);
    expect(phrase).not.toMatch(/\blive\b/i);
  }
  // Every phrase lib/crowd.js can say about a number, the same way.
  const crowdSource = read('lib/crowd.js');
  expect(crowdSource).not.toMatch(/live readings from the last four weeks/);
});

const DEMO_RULE_ENGINE_NOTE = 'An estimate from typical patterns for this kind of place';
const NO_CURVE_FALLBACK_METHOD = 'rule_engine_category_table';
const EM_DASH = new RegExp(String.fromCharCode(0x2014));
test('no phrase carries an em dash', () => {
  for (const v of ['venue_pattern_live', 'venue_pattern', 'model_live', 'model_alone', 'live_reading_1h', 'live_reading_3h',
    'live_reading_1h_adjusted', 'model_alone_adjusted', 'venue_pattern_live_adjusted']) {
    expect(numberSourcePhrase(v)).not.toMatch(EM_DASH);
  }
});

describe('the hourly chart caption comes from the bars drawn', () => {
  const ml = (numberSource) => (numberSource ? { predictionMethod: 'ml', numberSource } : { predictionMethod: 'ml' });
  const rule = { predictionMethod: 'rule_engine_no_baseline' };

  test('no bar with a source keeps the old caption (both switches off)', () => {
    expect(hourlySourcePhrase([ml(), ml(), rule])).toBeNull();
    expect(hourlySourcePhrase([])).toBeNull();
    expect(hourlySourcePhrase(null)).toBeNull();
    expect(hourlySourcePhrase([ml('something_new')])).toBeNull();
  });

  test('bars that all share one source take its words', () => {
    expect(hourlySourcePhrase([ml('venue_pattern_live'), ml('venue_pattern_live')])).toBe(numberSourcePhrase('venue_pattern_live'));
    expect(hourlySourcePhrase([ml('live_reading_1h')])).toBe("this venue's reading taken an hour ago");
  });

  test('a rule-engine bar beside named bars is said to be typical, never credited to the pattern', () => {
    // curve_offset on: the current hour had no baseline and the rule engine
    // answered it, every later bar is the venue's pattern.
    expect(hourlySourcePhrase([rule, ml('venue_pattern'), ml('venue_pattern')]))
      .toBe("this venue's usual pattern, and in hours not measured here yet, what is typical for a venue like yours");
    expect(hourlySourcePhrase([rule, ml('venue_pattern_live'), ml('venue_pattern')]))
      .toBe("this venue's usual pattern, with this venue's readings from the last four weeks in some hours, and in hours not measured here yet, what is typical for a venue like yours");
  });

  test('live readings come from each bar\'s own yes or no, never from a missing source', () => {
    const on = (numberSource, liveReadings) => ({ predictionMethod: 'ml', ...(numberSource ? { numberSource } : {}), liveReadings });
    expect(hourlySourcePhrase([on(null, true), on(null, true), on('live_reading_1h', true)]))
      .toBe("the Flock crowd model and this venue's readings from the last four weeks");
    expect(hourlySourcePhrase([on('model_live', true), on(null, true)]))
      .toBe("the Flock crowd model and this venue's readings from the last four weeks");
    // A no is a no.
    expect(hourlySourcePhrase([on('model_live', true), on(null, false)]))
      .toBe("the Flock crowd model, with this venue's readings from the last four weeks in some hours");
    expect(hourlySourcePhrase([on('model_alone', false), on(null, false)])).toBe('the Flock crowd model');
    // A rule-engine hour is a no whatever it says.
    expect(hourlySourcePhrase([{ predictionMethod: 'rule_engine_fallback', liveReadings: false }, on('venue_pattern_live', true)]))
      .toBe("this venue's usual pattern and its readings from the last four weeks, and in hours not measured here yet, what is typical for a venue like yours");
  });

  test('live readings are named for every bar, some bars, or none, as the bars say', () => {
    // The current hour used a reading; the evening had none to use.
    expect(hourlySourcePhrase([ml('model_live'), ml(), ml()]))
      .toBe("the Flock crowd model, with this venue's readings from the last four weeks in some hours");
    expect(hourlySourcePhrase([ml('venue_pattern_live'), ml('venue_pattern')]))
      .toBe("this venue's usual pattern, with this venue's readings from the last four weeks in some hours");
    expect(hourlySourcePhrase([ml('live_reading_1h'), ml('model_live')]))
      .toBe("the Flock crowd model and this venue's readings from the last four weeks");
    expect(hourlySourcePhrase([ml('model_alone'), ml()])).toBe('the Flock crowd model');
    expect(hourlySourcePhrase([ml('live_reading_1h'), ml('live_reading_2h')])).toBe("this venue's readings taken in earlier hours");
  });

  test('no caption carries an em dash', () => {
    const sets = [[ml('model_live'), ml()], [ml('venue_pattern_live'), ml('venue_pattern')], [ml('live_reading_1h'), ml('live_reading_2h')],
      [rule, ml('venue_pattern')]];
    for (const s of sets) expect(hourlySourcePhrase(s)).not.toMatch(EM_DASH);
  });
});

test('every surface that credits the crowd model reads the number source first', () => {
  const card = read('components/venue/ConsumerVenueCard.js');
  expect(card).not.toMatch(/crowd model/i);
  expect(card).toMatch(/\{label\}\{!ownersNumber && <span style=\{\{ fontWeight: '500' \}\}> · Flock estimate<\/span>\}/);
  // The blended reports come from a four-week window for this time of week,
  // so no line may say the people adjusting the number are there now.
  expect(card).not.toMatch(/adjusted by people who are there/);
  expect(card).not.toMatch(/From the crowd model, /);
  // No chip reads the reply to call a number LIVE any more (the venue's
  // pattern alone included).
  expect(card).not.toMatch(/isLiveNow|'LIVE'/);

  const insights = read('components/VenueInsightCards.js');
  const dashboard = read('screens/VenueDashboard.js');
  const HELPER = /const hourlyTypicalWords = \(bars, modelVersion\) => \{\s*const phrase = hourlySourcePhrase\(bars\);\s*if \(phrase === null\) return modelVersion \? null : 'typical for your category';\s*if \(hourlyTypicalOnly\(bars\)\) return 'typical for your category';\s*return \/what is typical\/\.test\(phrase\) \? 'some hours typical for your category' : null;/;
  expect(insights).toMatch(HELPER);
  expect(dashboard).toMatch(HELPER);
  expect(insights).toMatch(/`Today hour by hour \(\$\{hourlyTypicalWords\(hourly, intel\?\.model\) \|\| 'projected'\}\)`/);
  expect(dashboard).toMatch(/`Today, hour by hour \(\$\{hourlyTypicalWords\(venueIntel\.todayHourly, venueIntel\.model\) \|\| 'projected'\}\)`/);
  // Every phrase that names an hour not measured here says "what is typical",
  // which is what the helper reads.
  expect(hourlySourcePhrase([{ predictionMethod: 'rule_engine_no_baseline' }, { predictionMethod: 'ml', numberSource: 'venue_pattern' }])).toMatch(/what is typical/);
  expect(insights).not.toMatch(/intel\.numberSource/);
  expect(dashboard).not.toMatch(/venueIntel\.numberSource/);

  const demo = read('website/LiveDemo.js');
  expect(demo).toMatch(/const crowdBars = hourly\.filter\(\(h\) => h && h\.open !== false\);/);
  expect(demo).toMatch(/const note = demoNoteLead\(crowdBars, selected\);/);
  // No live dot beside it.
  expect(demo).not.toMatch(/note\?\.live|lpd-live-dot/);
  // A covered card's note is null (below): no lead, no "updated", no line.
  expect(demo).toMatch(/\{note && \(\s*<p className="lpd-note">/);
  expect(demo).toMatch(/\{note\.text\}\{ageMs != null/);
  expect(demo).not.toMatch(/Tap another pin to compare/);
  // No note is worded in the component any more, so no strip can fall back
  // to the model's words there.
  expect(demo).not.toMatch(/'Live from the model inside Flock'/);
  expect(demo).not.toMatch(/`Live from \$\{/);

  expect(dashboard).not.toMatch(/stripPeaksFrom|from Flock's crowd model\./);
  expect(dashboard).toMatch(/\{stripRowMethod\(v\) && stripRowMethod\(v\) !== 'ml' && \(/);
  expect(dashboard).toMatch(/>typical for its category<\/span>/);
  expect(dashboard).not.toMatch(/v\.method && v\.method !== 'ml'/);
  // (Which peaks, evening or the whole day, follows the strip's own window;
  // stripWindowWords.test.js holds that part.)
});

describe("the public demo's note names what made its numbers, and never calls itself live", () => {
  const rule = () => ({ predictionMethod: 'rule_engine_no_baseline', liveReadings: false });
  const on = (numberSource, liveReadings) => ({ predictionMethod: 'ml', numberSource, liveReadings });

  test('a strip the rule engine made alone is a category estimate, not the model and not live', () => {
    const note = demoNoteLead(Array.from({ length: 12 }, rule), { confidence_basis: 'category_pattern' });
    expect(note).toEqual({ text: 'An estimate from typical patterns for this kind of place' });
    expect(note.text).not.toMatch(/model|live/i);
  });

  test('with no chart drawn, the headline decides the same way', () => {
    expect(demoNoteLead([], { confidence_basis: 'category_pattern' })).toEqual({ text: DEMO_RULE_ENGINE_NOTE });
    expect(demoNoteLead([], { confidence_basis: 'model_holdout' })).toEqual({ text: 'From the model inside Flock' });
    expect(demoNoteLead([], { confidence_basis: 'model_holdout', number_source: 'venue_pattern_live' }))
      .toEqual({ text: "From this venue's usual pattern and its readings from the last four weeks" });
    expect(demoNoteLead([], { confidence_basis: 'model_holdout', number_source: 'venue_pattern' }))
      .toEqual({ text: "From this venue's usual pattern" });
  });

  test("the no-curve fallback's numbers are what is typical for this kind of place, never live", () => {
    const table = () => ({ predictionMethod: NO_CURVE_FALLBACK_METHOD, numberSource: 'category_typical', liveReadings: false });
    expect(demoNoteLead(Array.from({ length: 12 }, table), {}))
      .toEqual({ text: 'From what is typical for this kind of place at each hour of the week' });
    // With no chart drawn the headline carries the same source, and it is no
    // model's number however its basis reads.
    for (const basis of ['category_pattern', 'model_holdout', undefined]) {
      const note = demoNoteLead([], { confidence_basis: basis, number_source: 'category_typical' });
      expect(note.text).not.toMatch(/^Live/);
    }
  });

  test('a strip with live readings in it says so in words, and the pattern alone says it is the pattern', () => {
    expect(demoNoteLead([on('venue_pattern_live', true), on('venue_pattern', false)], {}))
      .toEqual({ text: "From this venue's usual pattern, with this venue's readings from the last four weeks in some hours" });
    expect(demoNoteLead([on('live_reading_1h', true)], {})).toEqual({ text: "From this venue's reading taken an hour ago" });
    expect(demoNoteLead([on('venue_pattern', false), on('venue_pattern', false)], {}))
      .toEqual({ text: "From this venue's usual pattern" });
    expect(demoNoteLead([rule(), on('venue_pattern', false)], {}))
      .toEqual({ text: "From this venue's usual pattern, and in hours not measured there yet, what is typical for a venue like this one" });
  });

  test("with both switches off the model's own strip keeps the old words, and names any rule-engine hours", () => {
    expect(demoNoteLead([{ predictionMethod: 'ml' }, { predictionMethod: 'ml' }], { confidence_basis: 'model_holdout' }))
      .toEqual({ text: 'From the model inside Flock' });
    expect(demoNoteLead([rule(), { predictionMethod: 'ml' }], {}))
      .toEqual({ text: 'From the model inside Flock, and in hours not measured there yet, what is typical for a venue like this one' });
  });

  test('a bar or a headline with no method is never taken for the model', () => {
    expect(demoNoteLead([{ score: 40 }, null], null)).toEqual({ text: DEMO_RULE_ENGINE_NOTE });
    expect(demoNoteLead([], {})).toEqual({ text: DEMO_RULE_ENGINE_NOTE });
    expect(demoNoteLead(null, null)).toEqual({ text: DEMO_RULE_ENGINE_NOTE });
  });

  test('a covered card gets no note, and a card that keeps its number keeps one', () => {
    const covered = {
      place_id: 'PLACE_COVERED', name: 'Good Dog Bar', address: '1 Main St', is_open: true, age_ms: 1200,
      score: null, label: null, confidence_basis: null, confidence: null, confidence_measurement: null,
      best_time: null, best_hour: null, best_index: null, best_is_now: null, peak_hours: null, hourly: [],
      forecast_locked: true, crowd_locked: true,
    };
    expect(demoNoteLead([], covered)).toBeNull();
    expect(demoNoteLead(covered.hourly, covered)).toBeNull();
    // Only the forecast locked (backend gateDemoCard): the headline number is
    // still on the dial, so the note still says what made it.
    expect(demoNoteLead([], { score: 40, confidence_basis: 'category_pattern', forecast_locked: true, hourly: [] }))
      .toEqual({ text: DEMO_RULE_ENGINE_NOTE });
    expect(demoNoteLead([], { score: 40, number_source: 'venue_pattern_live', confidence_basis: 'model_holdout', forecast_locked: true }))
      .toEqual({ text: "From this venue's usual pattern and its readings from the last four weeks" });
  });

  test('no note starts with Live, whatever made it', () => {
    const sets = [[on('venue_pattern_live', true)], [on('live_reading_1h', true)], [{ predictionMethod: 'ml' }],
      [rule(), { predictionMethod: 'ml' }], [rule()], [on('venue_pattern', false)]];
    for (const bars of sets) {
      const note = demoNoteLead(bars, { confidence_basis: 'model_holdout' });
      expect(Object.keys(note)).toEqual(['text']);
      expect(note.text).not.toMatch(/^Live/);
    }
    expect(demoNoteLead([], { confidence_basis: 'model_holdout' }).text).toBe('From the model inside Flock');
  });

  test('no note carries an em dash', () => {
    for (const bars of [[rule()], [on('venue_pattern_live', true)], [rule(), { predictionMethod: 'ml' }]]) {
      expect(demoNoteLead(bars, {}).text).not.toMatch(EM_DASH);
    }
  });
});

test('a visitor is never addressed as the venue in the demo\'s caption', () => {
  const rule = { predictionMethod: 'rule_engine_no_baseline', liveReadings: false };
  const bars = [{ predictionMethod: 'ml', numberSource: 'venue_pattern', liveReadings: false }, rule];
  expect(hourlySourcePhrase(bars, { reader: 'visitor' }))
    .toBe("this venue's usual pattern, and in hours not measured there yet, what is typical for a venue like this one");
  expect(hourlySourcePhrase(bars)).toMatch(/a venue like yours$/);
  expect(hourlySourcePhrase(bars, { reader: 'visitor' })).not.toMatch(/yours/);
});

describe("a carried reading's age is said in words, and it is never called live", () => {
  const ml = (numberSource) => ({ predictionMethod: 'ml', numberSource });
  const rule = { predictionMethod: 'rule_engine_no_baseline', liveReadings: false };
  test('a reading carried forward from an earlier hour is never called live', () => {
    // The chart caption, and the website demo's note all said "live
    // readings from earlier hours" of readings an hour or more old.
    const CARRIED_LIVE = /live readings?[^,]*earlier hours?/i;
    const carried = [
      hourlySourcePhrase([ml('live_reading_1h'), ml('live_reading_2h')]),
      hourlySourcePhrase([ml('live_reading_1h'), ml('live_reading_2h')], { reader: 'visitor' }),
      hourlySourcePhrase([rule, ml('live_reading_1h'), ml('live_reading_3h')]),
      demoNoteLead([ml('live_reading_1h'), ml('live_reading_2h')], null).text,
    ];
    for (const phrase of carried) {
      expect(typeof phrase).toBe('string');
      expect(phrase).toMatch(/earlier hour/);
      expect(phrase).not.toMatch(CARRIED_LIVE);
    }
    expect(demoNoteLead([ml('live_reading_1h'), ml('live_reading_2h')], null).text).toBe("From this venue's readings taken in earlier hours");
  });
});

// Every surface says what that is, typical for this kind of place at that hour, and never
// this venue's pattern, the model or a live reading.
describe('the category table\'s number is typical for this kind of place, never this venue, the model or live', () => {
  const R = 'adjusted by visitor reports from this time of week over the last four weeks';
  const NOT_THIS_VENUE = /this venue|crowd model|\blive\b|usual pattern/;

  test('its source has its own words, adjusted or not', () => {
    expect(numberSourcePhrase('category_typical')).toBe('what is typical for this kind of place at this hour of the week');
    expect(numberSourcePhrase('category_typical_adjusted'))
      .toBe(`what is typical for this kind of place at this hour of the week, ${R}`);
    for (const v of ['category_typical', 'category_typical_adjusted']) {
      expect(numberSourcePhrase(v)).not.toMatch(NOT_THIS_VENUE);
      expect(numberSourcePhrase(v)).not.toMatch(EM_DASH);
    }
  });

  test('a chart of its hours says every bar is typical for this kind of place, for an owner or a visitor', () => {
    const typical = { predictionMethod: NO_CURVE_FALLBACK_METHOD, numberSource: 'category_typical', liveReadings: false };
    const rule = { predictionMethod: 'rule_engine_no_baseline', liveReadings: false };
    const words = 'what is typical for this kind of place at each hour of the week';
    expect(hourlySourcePhrase([typical, typical, typical])).toBe(words);
    expect(hourlySourcePhrase([typical, typical], { reader: 'visitor' })).toBe(words);
    // An hour the rule engine made beside them is typical for a venue like
    // this too, so the same words are true of every bar.
    expect(hourlySourcePhrase([rule, typical, typical])).toBe(words);
    expect(hourlyTypicalOnly([typical, typical])).toBe(true);
    expect(hourlyTypicalOnly([rule, typical])).toBe(true);
    expect(hourlySourcePhrase([typical])).not.toMatch(NOT_THIS_VENUE);
    // With no category bar and no other source, the chart keeps its old caption.
    expect(hourlySourcePhrase([rule, rule])).toBeNull();
    expect(hourlyTypicalOnly([rule, rule])).toBe(false);
  });

  test('beside bars measured at this venue its hours take the not-measured-here words, and the chart is not typical-only', () => {
    const typical = { predictionMethod: NO_CURVE_FALLBACK_METHOD, numberSource: 'category_typical', liveReadings: false };
    const pattern = { predictionMethod: 'ml', numberSource: 'venue_pattern', liveReadings: false };
    expect(hourlySourcePhrase([pattern, typical]))
      .toBe("this venue's usual pattern, and in hours not measured here yet, what is typical for a venue like yours");
    expect(hourlySourcePhrase([pattern, typical], { reader: 'visitor' }))
      .toBe("this venue's usual pattern, and in hours not measured there yet, what is typical for a venue like this one");
    expect(hourlyTypicalOnly([pattern, typical])).toBe(false);
    expect(hourlyTypicalOnly([pattern])).toBe(false);
    expect(hourlyTypicalOnly(null)).toBe(false);
  });
});

test("a nearby row is labelled off its peak's method when it has one, else its current one", () => {
  expect(stripRowMethod({ method: 'ml', peakMethod: 'rule_engine_no_baseline', peakLiveReadings: false })).toBe('rule_engine_no_baseline');
  expect(stripRowMethod({ method: 'ml', peakScore: 60 })).toBe('ml');
  expect(stripRowMethod({ method: 'rule_engine', peakScore: 40 })).toBe('rule_engine');
  expect(stripRowMethod(null)).toBeNull();
});
