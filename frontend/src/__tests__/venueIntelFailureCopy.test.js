/** The venue numbers sit behind a metered lookup. */

const fs = require('fs');
const path = require('path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');

/** The two helpers, as written. */
const source = (() => {
  const at = APP.indexOf('const servedReason = (err) => (');
  expect(at).toBeGreaterThan(-1);
  const end = APP.indexOf('});', APP.indexOf('const intelFailure = (err) => ({', at)) + 3;
  return APP.slice(at, end);
})();

/* Run the real source rather than a copy of it. */
const { intelFailure, servedReason } = new Function(
  `${source} return { intelFailure, servedReason };`
)();

describe('a refusal the server wrote is what the owner reads', () => {
  test('the metered-lookup 429 is passed through word for word', () => {
    const err = Object.assign(
      new Error('This account has looked up 30 venues in the last hour, which is the limit. Your numbers come back in about 17 minutes.'),
      { status: 429, data: { retryAfterSeconds: 986 } }
    );
    const out = intelFailure(err);
    expect(out.reason).toBe(err.message);
    expect(out.available).toBe(false);
    expect(out.code).toBe('load_failed');
  });

  test('the shared daily Places refusal is passed through too', () => {
    const err = Object.assign(
      new Error('Flock has reached its shared Google Places limit for the day. Your dashboard numbers come back tomorrow. Nothing on your account caused this.'),
      { status: 429 }
    );
    expect(intelFailure(err).reason).toBe(err.message);
  });

  test('any other answered refusal keeps the line written for it', () => {
    for (const status of [403, 500, 503]) {
      const err = Object.assign(new Error('A sentence somebody wrote for this.'), { status });
      expect(intelFailure(err).reason).toBe('A sentence somebody wrote for this.');
    }
  });
});

describe('the connection line is kept for the case it describes', () => {
  const CONNECTION = 'The forecast request did not come back. Check your connection and try again.';

  test('a request that never reached a server gets it', () => {
    const offline = Object.assign(new Error('No connection.'), { isOffline: true });
    expect(intelFailure(offline).reason).toBe(CONNECTION);
    const timedOut = Object.assign(new Error('Timed out.'), { isTimeout: true });
    expect(intelFailure(timedOut).reason).toBe(CONNECTION);
  });

  test('a status with nothing to say gets it rather than an empty card', () => {
    expect(intelFailure(Object.assign(new Error('   '), { status: 502 })).reason).toBe(CONNECTION);
    expect(intelFailure(Object.assign(new Error(''), { status: 502 })).reason).toBe(CONNECTION);
  });

  test('nothing at all still produces a card', () => {
    expect(intelFailure(undefined).reason).toBe(CONNECTION);
    expect(intelFailure(null).reason).toBe(CONNECTION);
  });
});

describe('both readers go through it', () => {
  /* Two call sites load this endpoint: the tab effect and the Try again behind the
     failure card. */
  test('neither writes the connection line inline any more', () => {
    const inline = APP.split('\n').filter(
      (l) => l.includes('The forecast request did not come back')
    );
    // Once, inside the helper. Anywhere else is a call site that skipped it.
    expect(inline).toHaveLength(1);
  });

  test('the map card on the next tab over goes through the same rule', () => {
    expect(APP).toMatch(/setVenueMapState\(\{ available: false, reason: 'load_failed', detail: servedReason\(e\) \}\)/);
    const dash = fs.readFileSync(
      path.join(__dirname, '..', 'screens', 'VenueDashboard.js'), 'utf8'
    ).replace(/\r\n/g, '\n');
    expect(dash).toMatch(/venueMapState\.detail\s*\n?\s*\|\| 'The venue lookup failed\./);
  });

  test('the effect asks the three Roost reads only of a plan the server named as Roost', () => {
    /* A tier not known yet asks nothing, and venueTierKnown re-runs the effect once it
       is. */
    expect(APP).toMatch(/if \(venueTab === 'analytics' && venueTierKnown && \(venueTier === 'pro' \|\| venueTier === 'premium'\)\) \{\n\s*getVenueIntelligence\(\)/);
    expect(APP).toMatch(/\}, \[venueTab, venueProfile\?\.google_place_id, venueProfile\?\.verification_status, venueTier, venueTierKnown\]\);/);
  });

  test('the effect and the retry both call it', () => {
    expect(APP).toMatch(/getVenueIntelligence\(\)\.then\(\(d\) => \{ if \(venueIntelSeqRef\.current === intelSeq\) setVenueIntel\(d\); \}\)\.catch\(\(e\) => \{ if \(venueIntelSeqRef\.current === intelSeq\) setVenueIntel\(intelFailure\(e\)\); \}\);/);
    const retry = APP.slice(APP.indexOf('const retryVenueIntel = () => {'));
    expect(retry.slice(0, retry.indexOf('};'))).toMatch(/\.catch\(\(e\) => \{ if \(venueIntelSeqRef\.current === intelSeq\) setVenueIntel\(intelFailure\(e\)\); \}\)/);
  });
});

/* One brace-matched block starting at the first `{` at or after `from`, skipping strings and
   comments (busyNowExpires.test.js's helper). */
function blockFrom(source, from) {
  if (from === -1) throw new Error('blockFrom: the block moved');
  let i = source.indexOf('{', from);
  let depth = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') { i = source.indexOf('\n', i); if (i === -1) break; continue; }
    if (ch === '/' && next === '*') { const end = source.indexOf('*/', i + 2); i = end === -1 ? source.length : end + 2; continue; }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i += 1;
      while (i < source.length) {
        if (source[i] === '\\') { i += 2; continue; }
        if (source[i] === quote) { i += 1; break; }
        i += 1;
      }
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(source.indexOf('{', from), i + 1);
    }
    i += 1;
  }
  throw new Error('blockFrom: unterminated block');
}

describe('of two forecast answers, only the newest is drawn', () => {
  // The tab's effect and the Try again handler, run as written against reads answered by hand.
  const TAB_EFFECT = blockFrom(APP, APP.lastIndexOf('useEffect(() => {', APP.indexOf("if ((venueTab !== 'analytics' && venueTab !== 'map') || !venueProfile) return;")));
  const TRY_AGAIN = blockFrom(APP, APP.indexOf('const retryVenueIntel = () => {'));
  const run = (block, scope) => new Function(...Object.keys(scope), block)(...Object.values(scope));

  const FORECAST = { available: true, week: [] };
  const REFUSAL = { available: false, unverified: true, reason: 'Not verified yet.' };
  const never = () => new Promise(() => {});
  const flush = async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve(); };

  function dashboard() {
    const d = { intel: 'the failure card', seq: { current: 0 }, asked: [] };
    d.setVenueIntel = (v) => { d.intel = v; };
    d.getVenueIntelligence = () => new Promise((resolve, reject) => { d.asked.push({ resolve, reject }); });
    return d;
  }
  // One run of the effect, which React makes when the tab, place, status or plan changes.
  const tabReads = (d, over = {}) => run(TAB_EFFECT, {
    venueTab: 'analytics', venueProfile: { google_place_id: 'P' }, venueTier: 'pro', venueTierKnown: true,
    busyNowSeqRef: { current: 0 }, venueIntelSeqRef: d.seq,
    getVenueBusyNow: never, getVenueIntelligence: d.getVenueIntelligence, getVenueStrip: never, getVenueThisWeek: never,
    setVenueBusyNow: () => {}, setVenueIntel: d.setVenueIntel, setVenueStrip: () => {}, setVenueThisWeek: () => {},
    intelFailure,
    ...over,
  });
  const triesAgain = (d) => run(TRY_AGAIN, {
    setVenueIntel: d.setVenueIntel, getVenueIntelligence: d.getVenueIntelligence, intelFailure, venueIntelSeqRef: d.seq,
  });

  test('Try again puts the loading line back, then draws its own answer or its own failure', async () => {
    const d = dashboard();
    triesAgain(d);
    expect(d.intel).toBeNull();
    d.asked[0].resolve(FORECAST);
    await flush();
    expect(d.intel).toEqual(FORECAST);

    triesAgain(d);
    d.asked[1].reject(Object.assign(new Error('No connection.'), { isOffline: true }));
    await flush();
    expect(d.intel).toMatchObject({ available: false, code: 'load_failed' });
  });

  test('a Try again still out when the tab reads again cannot overwrite the newer answer', async () => {
    const d = dashboard();
    triesAgain(d);
    tabReads(d);
    d.asked[1].resolve(FORECAST);
    await flush();
    expect(d.intel).toEqual(FORECAST);
    d.asked[0].resolve(REFUSAL);
    await flush();
    expect(d.intel).toEqual(FORECAST);
  });

  test('nor can it by failing late', async () => {
    const d = dashboard();
    triesAgain(d);
    tabReads(d);
    d.asked[1].resolve(FORECAST);
    await flush();
    d.asked[0].reject(Object.assign(new Error('No connection.'), { isOffline: true }));
    await flush();
    expect(d.intel).toEqual(FORECAST);
  });

  test('answering first, it is not drawn in the newer read\'s place', async () => {
    const d = dashboard();
    triesAgain(d);
    tabReads(d);
    d.asked[0].resolve(REFUSAL);
    await flush();
    expect(d.intel).toBeNull();
    d.asked[1].resolve(FORECAST);
    await flush();
    expect(d.intel).toEqual(FORECAST);
  });

  test('the tab\'s read still out when Try again is tapped gives way to it', async () => {
    const d = dashboard();
    tabReads(d);
    triesAgain(d);
    d.asked[0].resolve(REFUSAL);
    await flush();
    expect(d.intel).toBeNull();
    d.asked[1].resolve(FORECAST);
    await flush();
    expect(d.intel).toEqual(FORECAST);
  });

  test('a change the tab reads no forecast for drops it too', async () => {
    const d = dashboard();
    triesAgain(d);
    tabReads(d, { venueTab: 'settings' });
    expect(d.asked).toHaveLength(1);
    d.asked[0].resolve(REFUSAL);
    await flush();
    expect(d.intel).toBeNull();
  });

  test('of two taps on Try again, the first answering last does not win', async () => {
    const d = dashboard();
    triesAgain(d);
    triesAgain(d);
    d.asked[1].resolve(FORECAST);
    await flush();
    d.asked[0].resolve(REFUSAL);
    await flush();
    expect(d.intel).toEqual(FORECAST);
  });

  test('the tab\'s own read is dropped once the tab has read again', async () => {
    const d = dashboard();
    const stop = tabReads(d);
    stop();
    tabReads(d);
    d.asked[1].resolve(FORECAST);
    await flush();
    d.asked[0].resolve(REFUSAL);
    await flush();
    expect(d.intel).toEqual(FORECAST);
  });
});
