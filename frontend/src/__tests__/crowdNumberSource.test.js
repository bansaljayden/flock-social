/**
 * A CROWD NUMBER IS ATTRIBUTED TO THE ARITHMETIC THAT MADE IT.
 *
 * The server keeps predictionMethod 'ml' for every number the model path
 * answered, including one a serving switch made from the venue's own weekly
 * pattern and its recent live readings with no model run at all. Those
 * responses carry `numberSource` (`number_source` on the public demo), and
 * every surface that says "the Flock crowd model" must read it first. With
 * both switches off the key is absent and each surface keeps the words it
 * already had.
 */
const fs = require('fs');
const path = require('path');
const {
  numberSourcePhrase, hourlySourcePhrase, isAdjustedSource, isPatternOnlySource, peersSourcePhrase, REPORTS_ADJUSTED_WORDS,
  cardSourceLine, stripRowMethod, stripPeakBars, demoNoteLead, DEMO_RULE_ENGINE_NOTE,
  isCategoryTypicalSource, hourlyTypicalOnly, NO_CURVE_FALLBACK_METHOD,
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
  // An hour-old reading beside the word live is the claim a recording caught
  // (2026-11-06). The age is the honest half, so it is the half that is said.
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
  expect(isAdjustedSource('live_reading_1h_adjusted')).toBe(true);
  expect(isAdjustedSource('venue_pattern_adjusted')).toBe(true);
  for (const v of ['live_reading_1h', 'venue_pattern', 'ml_adjusted', undefined, null, '']) {
    expect(isAdjustedSource(v)).toBe(false);
  }
});

// Collection ended on 2026-11-25, and with a serving switch on the served
// offset keeps reading a venue's readings for 28 days
// (backend/services/mlPredictor.js OFFSET_WINDOW_HOURS, trailingOffsetBefore).
// A number they moved can rest on readings weeks old, so the words say how far
// back the readings reach and never call them recent. If the window changes,
// these words change with it. And they are never called live: from 23 October
// every reading the provider sent as live was generated from its own weekly
// forecast, so no reading inside that window is a live one (2026-11-27).
test('the four-week readings are said to be from the offset window, never recent and never live', () => {
  const predictor = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'backend', 'services', 'mlPredictor.js'), 'utf8');
  expect(predictor).toMatch(/const OFFSET_WINDOW_HOURS = 28 \* 24;/);
  const on = (numberSource, liveReadings) => ({ predictionMethod: 'ml', numberSource, liveReadings });
  const phrases = [
    numberSourcePhrase('venue_pattern_live'),
    numberSourcePhrase('model_live'),
    numberSourcePhrase('model_live_adjusted'),
    hourlySourcePhrase([on('model_live', true), on('model_alone', false)]),
    peersSourcePhrase([on('venue_pattern_live', true), on('venue_pattern_live', true)]),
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
    // The server names no source for an hour whose live offset landed on the
    // stored offset's score, and says yes to live readings for it. Read from
    // absence, this strip was "in some hours"; every bar used live readings.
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
  // The source line under the dial went with the app's fine print
  // (2026-11-28). The card credits no engine at all now: the label beside the
  // dial says "Flock estimate" for every number that is not the owner's, which
  // is true whatever made it. lib/crowd cardSourceLine is still exercised with
  // real payloads below, for any surface that takes it up again.
  expect(card).not.toMatch(/cardSourceLine/);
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
  // The hourly charts read the bars they draw FIRST, before the current
  // score's model version: a rule-engine current hour must not title pattern
  // bars as the rule engine's. The caption under each chart went with the fine
  // print (2026-11-28); its one qualifier, whether the bars are this venue's
  // or what is typical for its category, is in the chart's title, worded by
  // hourlyTypicalWords (one copy in each file: the dashboard imports the
  // cards, so they cannot share one).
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
  // The note under the chart reads the bars drawn as a crowd first, and the
  // headline only when no chart is drawn; lib/crowd demoNoteLead, run with
  // payloads below, words it.
  expect(demo).toMatch(/const crowdBars = hourly\.filter\(\(h\) => h && h\.open !== false\);/);
  expect(demo).toMatch(/const note = demoNoteLead\(crowdBars, selected\);/);
  // No live dot beside it (2026-11-06).
  expect(demo).not.toMatch(/note\?\.live|lpd-live-dot/);
  // A covered card's note is null (below): no lead, no "updated", no line.
  // The "Tap another pin to compare." hint that shared it went with the
  // site's fine print on 2026-11-28; the source words stay, because they are
  // what keeps the number from reading as something it is not.
  expect(demo).toMatch(/\{note && \(\s*<p className="lpd-note">/);
  expect(demo).toMatch(/\{note\.text\}\{ageMs != null/);
  expect(demo).not.toMatch(/Tap another pin to compare/);
  // No note is worded in the component any more, so no strip can fall back
  // to the model's words there.
  expect(demo).not.toMatch(/'Live from the model inside Flock'/);
  expect(demo).not.toMatch(/`Live from \$\{/);

  // The strip's caption went with the fine print (2026-11-28), so no line
  // under it can credit the crowd model with peaks it did not make. What
  // keeps a row honest is its own label, which reads what made its peak, not
  // its current hour.
  expect(dashboard).not.toMatch(/stripPeaksFrom|from Flock's crowd model\./);
  expect(dashboard).toMatch(/\{stripRowMethod\(v\) && stripRowMethod\(v\) !== 'ml' && \(/);
  expect(dashboard).toMatch(/>typical for its category<\/span>/);
  expect(dashboard).not.toMatch(/v\.method && v\.method !== 'ml'/);
  // (Which peaks, evening or the whole day, follows the strip's own window;
  // stripWindowWords.test.js holds that part.)
});

// THE PUBLIC DEMO'S NOTE. With a serving switch on, a venue with no weekly
// curve (any place outside the corpus, and the demo takes coordinates from
// anywhere) is scored by the rule engine every hour, so no bar names a source.
// The note then fell back to "Live from the model inside Flock" over a
// category estimate no model and no live reading touched. Since 2026-11-06 no
// note says "Live" at all, and the demo draws no green dot beside one: the
// words say what made the number and the "updated" tail says how old it is.
describe("the public demo's note names what made its numbers, and never calls itself live", () => {
  const rule = () => ({ predictionMethod: 'rule_engine_no_baseline', liveReadings: false });
  const on = (numberSource, liveReadings) => ({ predictionMethod: 'ml', numberSource, liveReadings });

  test('a strip the rule engine made alone is a category estimate, not the model and not live', () => {
    const note = demoNoteLead(Array.from({ length: 12 }, rule), { confidence_basis: 'category_pattern' });
    expect(note).toEqual({ text: 'An estimate from typical patterns for this kind of place' });
    expect(note.text).not.toMatch(/model|live/i);
    // The words the in-app card gives the same number.
    expect(cardSourceLine({ confidenceBasis: 'category_pattern', predictionMethod: 'rule_engine_no_baseline' })).toBe(`${note.text}.`);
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

  // Past three venues a day with the paywall on, the demo covers the card
  // (backend routes/publicCrowd.js coverDemoCard): venue facts only, no score,
  // no basis, no bars, crowd_locked. No number is on screen, so a note naming
  // where one came from would describe a number the visitor was not given,
  // and for a venue Flock has a weekly pattern for, name the wrong source too.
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

describe('the card\'s line under the dial names the engine that actually scored it', () => {
  const R = REPORTS_ADJUSTED_WORDS;
  test('visitor reports blended into a rule-engine number never credit the crowd model', () => {
    // No ML baseline, three verified reports: the rule engine's number,
    // blended. Both switches off, so no numberSource.
    for (const pm of ['rule_engine', 'rule_engine_no_baseline', 'rule_engine_fallback', 'rule_engine_baseline_refused', null, undefined]) {
      const line = cardSourceLine({ confidenceBasis: 'user_reports', predictionMethod: pm });
      expect(line).toBe(`From what is typical for a venue like this, ${R}.`);
      expect(line).not.toMatch(/model/);
    }
  });

  test('the switched-off lines for a model number keep their words exactly', () => {
    expect(cardSourceLine({ confidenceBasis: 'user_reports', predictionMethod: 'ml' })).toBe(`From the crowd model, ${R}.`);
    expect(cardSourceLine({ confidenceBasis: 'model_holdout', predictionMethod: 'ml' })).toBe('From the Flock crowd model.');
    expect(cardSourceLine({ confidenceBasis: 'model_unverified_axis', predictionMethod: 'ml' })).toBe('From the Flock crowd model.');
    expect(cardSourceLine({ confidenceBasis: 'category_pattern', predictionMethod: 'rule_engine' }))
      .toBe('An estimate from typical patterns for this kind of place.');
    expect(cardSourceLine({ confidenceBasis: 'owner_report', predictionMethod: 'owner_report', ownerReport: { noun: 'cafe' } }))
      .toBe('From the cafe itself, not a Flock estimate.');
    expect(cardSourceLine({ confidenceBasis: 'owner_report', predictionMethod: 'owner_report' }))
      .toBe('From the venue itself, not a Flock estimate.');
    expect(cardSourceLine(null)).toBeNull();
  });

  test('a named source says what made the number, and the reports words once', () => {
    expect(cardSourceLine({ confidenceBasis: 'model_holdout', predictionMethod: 'ml', numberSource: 'venue_pattern' }))
      .toBe("From this venue's usual pattern.");
    expect(cardSourceLine({ confidenceBasis: 'user_reports', predictionMethod: 'ml', numberSource: 'live_reading_1h_adjusted' }))
      .toBe(`From this venue's reading taken an hour ago, ${R}.`);
    expect(cardSourceLine({ confidenceBasis: 'user_reports', predictionMethod: 'ml', numberSource: 'venue_pattern' }))
      .toBe(`From this venue's usual pattern, ${R}.`);
  });

  test('no card line carries an em dash', () => {
    const payloads = [
      { confidenceBasis: 'user_reports', predictionMethod: 'rule_engine' },
      { confidenceBasis: 'user_reports', predictionMethod: 'ml' },
      { confidenceBasis: 'model_holdout', predictionMethod: 'ml', numberSource: 'venue_pattern_live' },
    ];
    for (const p of payloads) expect(cardSourceLine(p)).not.toMatch(EM_DASH);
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

test('the reports words say when the reports are from, never that people are there now', () => {
  expect(REPORTS_ADJUSTED_WORDS).toBe('adjusted by visitor reports from this time of week over the last four weeks');
  expect(REPORTS_ADJUSTED_WORDS).not.toMatch(/who are there|right now|\bnow\b/);
  expect(REPORTS_ADJUSTED_WORDS).not.toMatch(EM_DASH);
});

test('only the pattern alone, adjusted or not, is a pattern-only source', () => {
  expect(isPatternOnlySource('venue_pattern')).toBe(true);
  expect(isPatternOnlySource('venue_pattern_adjusted')).toBe(true);
  for (const v of ['venue_pattern_live', 'venue_pattern_live_adjusted', 'model_alone', 'model_live', 'live_reading_1h', undefined, null, '', 'ml']) {
    expect(isPatternOnlySource(v)).toBe(false);
  }
});

describe('the strip of nearby peaks is captioned from the rows drawn, one per venue', () => {
  const row = (numberSource, liveReadings, predictionMethod = 'ml') => ({ predictionMethod, ...(numberSource ? { numberSource } : {}), liveReadings });

  test('no row with a source and no rule-engine peak keeps the old caption (both switches off, or all model)', () => {
    expect(peersSourcePhrase([])).toBeNull();
    expect(peersSourcePhrase(null)).toBeNull();
    expect(peersSourcePhrase([row(null, true), row(null, false)])).toBeNull();
  });

  test('a rule-engine peak is never captioned as the crowd model\'s', () => {
    // Every peak the rule engine's: nothing the model made is on the strip.
    expect(peersSourcePhrase([row(null, false, 'rule_engine_no_baseline'), row(null, false, 'rule_engine')]))
      .toBe("what is typical for each venue's category");
    // A source on a rule-engine row is not read as the row's arithmetic.
    expect(peersSourcePhrase([row('venue_pattern', false, 'rule_engine_no_baseline')]))
      .toBe("what is typical for each venue's category");
    // Model peaks beside rule-engine ones name both.
    expect(peersSourcePhrase([row(null, false), row(null, false, 'rule_engine_no_baseline')]))
      .toBe('the Flock crowd model, or what is typical for the category where a row says so');
    expect(peersSourcePhrase([row('venue_pattern', false), row(null, false, 'rule_engine')]))
      .toBe("each venue's usual pattern, or what is typical for the category where a row says so");
  });

  test('a row whose current hour is the model\'s but whose peak is the rule engine\'s is labelled and captioned off the peak', () => {
    const switchedRow = { name: 'Next Door', method: 'ml', peakScore: 70, peakMethod: 'rule_engine_no_baseline', peakLiveReadings: false };
    const you = { name: 'You', method: 'ml', peakScore: 60, peakMethod: 'ml', peakNumberSource: 'venue_pattern', peakLiveReadings: false };
    expect(stripRowMethod(switchedRow)).toBe('rule_engine_no_baseline');
    expect(stripRowMethod(you)).toBe('ml');
    const caption = peersSourcePhrase(stripPeakBars([you, switchedRow]));
    expect(caption).toBe("each venue's usual pattern, or what is typical for the category where a row says so");
    expect(peersSourcePhrase(stripPeakBars([{ ...you, peakMethod: 'rule_engine', peakNumberSource: undefined }, switchedRow])))
      .toBe("what is typical for each venue's category");
  });

  test('with both switches off the rows keep their labels and the caption its words', () => {
    // No row carries a peak field then: the current method decides the label
    // and no bar reaches the caption.
    const offRows = [{ name: 'You', method: 'ml', peakScore: 60 }, { name: 'Them', method: 'rule_engine', peakScore: 40 }];
    expect(stripRowMethod(offRows[0])).toBe('ml');
    expect(stripRowMethod(offRows[1])).toBe('rule_engine');
    expect(stripPeakBars(offRows)).toEqual([]);
    expect(peersSourcePhrase(stripPeakBars(offRows))).toBeNull();
    expect(stripRowMethod(null)).toBeNull();
  });

  test('the pattern is each venue\'s, never "this venue\'s"', () => {
    expect(peersSourcePhrase([row('venue_pattern', false), row('venue_pattern', false)])).toBe("each venue's usual pattern");
    expect(peersSourcePhrase([row('venue_pattern_live', true), row('venue_pattern_live', true)]))
      .toBe("each venue's usual pattern and readings from the last four weeks");
    expect(peersSourcePhrase([row('venue_pattern_live', true), row('venue_pattern', false)]))
      .toBe("each venue's usual pattern, with readings from the last four weeks for some venues");
  });

  test('model rows beside pattern rows name both, and carried readings are named as readings', () => {
    expect(peersSourcePhrase([row('venue_pattern', false), row(null, false)]))
      .toBe("each venue's usual pattern or the Flock crowd model");
    expect(peersSourcePhrase([row('live_reading_2h', true), row('live_reading_1h', true)])).toBe('readings taken in earlier hours');
    expect(peersSourcePhrase([row('venue_pattern', false), row('live_reading_1h', true)]))
      .toBe("each venue's usual pattern, or a reading taken in an earlier hour");
  });

  test('no strip caption says "this venue" or carries an em dash', () => {
    const sets = [[row('venue_pattern', false)], [row('venue_pattern_live', true), row(null, false)], [row('live_reading_3h', true)]];
    for (const s of sets) {
      expect(peersSourcePhrase(s)).not.toMatch(/this venue/);
      expect(peersSourcePhrase(s)).not.toMatch(EM_DASH);
    }
  });
});

describe("a carried reading's age is said in words, and it is never called live", () => {
  const ml = (numberSource) => ({ predictionMethod: 'ml', numberSource });
  const rule = { predictionMethod: 'rule_engine_no_baseline', liveReadings: false };
  const row = (numberSource, liveReadings) => ({ predictionMethod: 'ml', ...(numberSource ? { numberSource } : {}), liveReadings });
  test('a reading carried forward from an earlier hour is never called live', () => {
    // The chart caption, the strip caption and the website demo's note all
    // said "live readings from earlier hours" of readings an hour or more
    // old. They say "readings taken in earlier hours" now, as the single-source
    // line says "this venue's reading taken an hour ago".
    const CARRIED_LIVE = /live readings?[^,]*earlier hours?/i;
    const carried = [
      hourlySourcePhrase([ml('live_reading_1h'), ml('live_reading_2h')]),
      hourlySourcePhrase([ml('live_reading_1h'), ml('live_reading_2h')], { reader: 'visitor' }),
      hourlySourcePhrase([rule, ml('live_reading_1h'), ml('live_reading_3h')]),
      peersSourcePhrase([row('live_reading_2h', true), row('live_reading_1h', true)]),
      peersSourcePhrase([row('venue_pattern', false), row('live_reading_1h', true)]),
      peersSourcePhrase([row(null, false), row('live_reading_4h', true)]),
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

// ---------------------------------------------------------------------------
// THE NO-CURVE FALLBACK. With CROWD_NO_CURVE_FALLBACK on, the server gives a
// venue with no curve of its own the artifact's typical level for its
// category at that weekday and hour: predictionMethod
// 'rule_engine_category_table', numberSource 'category_typical'. Every
// surface says what that is, typical for this kind of place at that hour, and
// never this venue's pattern, the model or a live reading.
// ---------------------------------------------------------------------------
describe('the category table\'s number is typical for this kind of place, never this venue, the model or live', () => {
  const R = REPORTS_ADJUSTED_WORDS;
  const NOT_THIS_VENUE = /this venue|crowd model|\blive\b|usual pattern/;

  test('its method is the server\'s, and its source has its own words, adjusted or not', () => {
    expect(NO_CURVE_FALLBACK_METHOD).toBe('rule_engine_category_table');
    // A rule_engine name, so builds that show LIVE over any other method
    // never show it over this one.
    expect(NO_CURVE_FALLBACK_METHOD.startsWith('rule_engine_')).toBe(true);
    expect(numberSourcePhrase('category_typical')).toBe('what is typical for this kind of place at this hour of the week');
    expect(numberSourcePhrase('category_typical_adjusted'))
      .toBe(`what is typical for this kind of place at this hour of the week, ${R}`);
    for (const v of ['category_typical', 'category_typical_adjusted']) {
      expect(numberSourcePhrase(v)).not.toMatch(NOT_THIS_VENUE);
      expect(numberSourcePhrase(v)).not.toMatch(EM_DASH);
      expect(isCategoryTypicalSource(v)).toBe(true);
      expect(isPatternOnlySource(v)).toBe(false);
    }
    expect(isAdjustedSource('category_typical_adjusted')).toBe(true);
    for (const v of ['venue_pattern', 'model_alone', 'live_reading_1h', 'category', 'category_pattern', undefined, null, '']) {
      expect(isCategoryTypicalSource(v)).toBe(false);
    }
  });

  test('the card\'s line says what is typical for this kind of place, with visitor reports or without', () => {
    const card = { predictionMethod: NO_CURVE_FALLBACK_METHOD, confidenceBasis: 'category_pattern', numberSource: 'category_typical' };
    expect(cardSourceLine(card)).toBe('From what is typical for this kind of place at this hour of the week.');
    const blended = { predictionMethod: NO_CURVE_FALLBACK_METHOD, confidenceBasis: 'user_reports', numberSource: 'category_typical_adjusted' };
    expect(cardSourceLine(blended)).toBe(`From what is typical for this kind of place at this hour of the week, ${R}.`);
    // A payload that carries the method and no source (a surface that does
    // not forward numberSource) is still not the model's, and keeps the
    // category words it always had.
    expect(cardSourceLine({ predictionMethod: NO_CURVE_FALLBACK_METHOD, confidenceBasis: 'category_pattern' }))
      .toBe('An estimate from typical patterns for this kind of place.');
    expect(cardSourceLine({ predictionMethod: NO_CURVE_FALLBACK_METHOD, confidenceBasis: 'user_reports' }))
      .toBe(`From what is typical for a venue like this, ${R}.`);
    for (const p of [card, blended]) {
      expect(cardSourceLine(p)).not.toMatch(NOT_THIS_VENUE);
      expect(cardSourceLine(p)).not.toMatch(EM_DASH);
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

  test('on the strip of nearby peaks its rows are typical for the category, and never credited to the model', () => {
    const row = (predictionMethod, numberSource) => ({ predictionMethod, ...(numberSource ? { numberSource } : {}), liveReadings: false });
    expect(peersSourcePhrase([row(NO_CURVE_FALLBACK_METHOD, 'category_typical'), row(NO_CURVE_FALLBACK_METHOD, 'category_typical')]))
      .toBe("what is typical for each venue's category");
    expect(peersSourcePhrase([row('ml', 'venue_pattern'), row(NO_CURVE_FALLBACK_METHOD, 'category_typical')]))
      .toBe("each venue's usual pattern, or what is typical for the category where a row says so");
    const strip = { name: 'Next Door', method: NO_CURVE_FALLBACK_METHOD, peakMethod: NO_CURVE_FALLBACK_METHOD, peakNumberSource: 'category_typical', peakLiveReadings: false };
    expect(stripRowMethod(strip)).toBe(NO_CURVE_FALLBACK_METHOD);
    expect(stripRowMethod({ name: 'Next Door', method: NO_CURVE_FALLBACK_METHOD })).not.toBe('ml');
  });
});
