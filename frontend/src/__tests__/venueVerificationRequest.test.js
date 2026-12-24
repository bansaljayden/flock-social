/** The verification request — the way out of a dead end. */

const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, screen, waitFor } = require('@testing-library/react');

const VenueInsightCards = require('../components/VenueInsightCards').default;

const SRC_DIR = path.resolve(__dirname, '..');
const API_SRC = fs.readFileSync(path.join(SRC_DIR, 'services', 'api.js'), 'utf8');
// The server's own sentences, copied from backend/utils/verificationCopy.js and
// routes/venueProfile.js. If these drift, the copy pin below is what notices.
const UNREQUESTED_REASON = 'Not verified yet. Request verification and we confirm you own this venue. Forecasts turn on once that clears.';
const PENDING_REASON = 'Verification requested. We confirm ownership by hand, and forecasts turn on once that clears. Nothing more is needed from you.';

const unverifiedPayload = (reason) => ({ available: false, unverified: true, reason, cards: [] });

const mount = (props = {}) => render(
  React.createElement(VenueInsightCards, {
    fetchCards: () => Promise.resolve(unverifiedPayload(UNREQUESTED_REASON)),
    colors: { navy: '#1B2A4A', red: '#EF4444' },
    now: new Date(2026, 7, 21, 20, 0, 0),
    ...props,
  })
);

// The intel card keeps the sentence and the button; this card says only what is closed,
// in both the un-requested and the pending state.
const UNVERIFIED_NOTE = "Roost's cards open once your venue is verified.";

describe('Roost card: why there are no cards, said once, and no button', () => {
  test('an unverified venue says what is closed, leaving the sentence to the intel card', async () => {
    mount();
    expect(await screen.findByText(UNVERIFIED_NOTE)).toBeInTheDocument();
    expect(screen.queryByText(UNREQUESTED_REASON)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('a pending request says the same, with nothing to press', async () => {
    mount({ fetchCards: () => Promise.resolve(unverifiedPayload(PENDING_REASON)) });
    expect(await screen.findByText(UNVERIFIED_NOTE)).toBeInTheDocument();
    expect(screen.queryByText(PENDING_REASON)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('an unavailable state that is not the unverified one reads its reason too', async () => {
    mount({
      fetchCards: () => Promise.resolve({ available: false, reason: 'No Google listing is linked to this venue yet, so the advisor is off. Write to social@flockcorp.com to link one.', cards: [] }),
    });
    expect(await screen.findByText(/No Google listing is linked/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('The wiring behind the button', () => {
  test('api.js POSTs the owner request to the route the server serves', () => {
    expect(API_SRC).toMatch(/export async function requestVenueVerification\(\)/);
    expect(API_SRC).toMatch(/'\/api\/venue-profile\/request-verification',\s*\{\s*method:\s*'POST',\s*changes:\s*\['venueProfile', 'venueEvents', 'venueReviews'\]\s*\}/);
  });
});

describe('A request the server settles at once', () => {
  test('a mount under the new key reads again instead of drawing the refusal', async () => {
    const cards = { available: true, cards: [], week: [] };
    const fetchCards = jest.fn()
      .mockResolvedValueOnce(unverifiedPayload(UNREQUESTED_REASON))
      .mockResolvedValueOnce(cards);
    const props = { fetchCards, colors: { navy: '#1B2A4A', red: '#EF4444' }, now: new Date(2026, 7, 21, 20, 0, 0) };
    const view = render(React.createElement(VenueInsightCards, { ...props, key: 'unverified' }));
    expect(await screen.findByText(UNVERIFIED_NOTE)).toBeInTheDocument();
    view.rerender(React.createElement(VenueInsightCards, { ...props, key: 'verified' }));
    await waitFor(() => expect(fetchCards).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(UNVERIFIED_NOTE)).toBeNull());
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

describe('Everything read while unverified is read again once the venue is verified', () => {
  // The handler, the flocks-feed reader and the forecast's Try again, run as written against a
  // server that answers when the test says.
  const APP_ONLY = fs.readFileSync(path.join(SRC_DIR, 'App.js'), 'utf8').replace(/\r\n/g, '\n');
  const HANDLER = blockFrom(APP_ONLY, APP_ONLY.indexOf('const requestVerificationNow = async () => {'));
  const FEED_READER = blockFrom(APP_ONLY, APP_ONLY.indexOf('const loadIncomingFlocks = React.useCallback(async () => {'));
  const TRY_AGAIN = blockFrom(APP_ONLY, APP_ONLY.indexOf('const retryVenueIntel = () => {'));
  const lift = (code, scope) => new Function(...Object.keys(scope), code)(...Object.values(scope));
  const flush = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); };

  const VERIFIED = { verification_status: 'verified', verification_requested_at: null, message: 'Your venue is verified.' };
  const WAITING = { verification_status: 'pending', verification_requested_at: '2026-12-22T15:00:00Z', message: 'Request received.' };
  const REFUSED_FEED = { flocks: [], unverified: true };

  // An unverified venue's dashboard after its first load: every read has answered, and the
  // feed's answer was the refusal.
  function dashboard(answer) {
    const state = {
      intel: unverifiedPayload(UNREQUESTED_REASON),
      loaded: { promotions: true, events: true, incomingFlocks: true },
      errors: { promotions: false, events: false, reviews: false, incomingFlocks: false, incomingFlocksLocked: false, incomingFlocksUnverified: true },
      flocks: [],
      profile: { verification_status: 'unverified', verification_requested_at: null },
      toasts: [],
    };
    const set = (key) => (v) => { state[key] = typeof v === 'function' ? v(state[key]) : v; };
    const feed = [];
    const getIncomingFlocks = jest.fn(() => new Promise((resolve) => { feed.push(resolve); }));
    const loadIncomingFlocks = lift(`return async () => ${FEED_READER};`, {
      getIncomingFlocks,
      setRealIncomingFlocks: set('flocks'),
      setVenueListLoaded: set('loaded'),
      setVenueListErrors: set('errors'),
      incomingFlocksSeqRef: { current: 0 },
    });
    const scope = {
      requestVenueVerification: async () => answer,
      setVerificationRequestNote: () => {},
      venueIntelSeqRef: { current: 0 },
      setVenueIntel: set('intel'),
      setVenueBusyNow: () => {},
      setVenueStrip: () => {},
      setVenueThisWeek: () => {},
      setVenueListLoaded: set('loaded'),
      setVenueListErrors: set('errors'),
      loadIncomingFlocks,
      loadVenueEvents: jest.fn(async () => true),
      loadVenueReviews: jest.fn(async () => true),
      ownerSensorRereadRef: { current: jest.fn() },
      showToast: (message) => state.toasts.push(message),
      setVenueProfile: set('profile'),
    };
    const request = () => lift(`return (async () => ${HANDLER})();`, scope);
    return { state, feed, getIncomingFlocks, loadIncomingFlocks, scope, request, set };
  }

  test('the flocks feed goes back to loading and is read again, in place of the refusal', async () => {
    const d = dashboard(VERIFIED);
    await d.request();
    expect(d.state.profile.verification_status).toBe('verified');
    expect(d.getIncomingFlocks).toHaveBeenCalledTimes(1);
    // What the Events tab's feed and the "In their vote" tile are drawn from.
    expect(d.state.loaded.incomingFlocks).toBe(false);
    expect(d.state.errors.incomingFlocksUnverified).toBe(false);

    d.feed[0]({ flocks: [{ id: 7 }] });
    await flush();
    expect(d.state.loaded.incomingFlocks).toBe(true);
    expect(d.state.errors.incomingFlocksUnverified).toBe(false);
    expect(d.state.flocks).toEqual([{ id: 7 }]);
  });

  test("each event's status, the owner's own replies and the sensor card are read again too", async () => {
    const d = dashboard(VERIFIED);
    await d.request();
    expect(d.scope.loadVenueEvents).toHaveBeenCalledTimes(1);
    expect(d.scope.loadVenueReviews).toHaveBeenCalledTimes(1);
    expect(d.scope.ownerSensorRereadRef.current).toHaveBeenCalledTimes(1);
    expect(d.scope.ownerSensorRereadRef.current).toHaveBeenCalledWith(true);
  });

  test('a dashboard whose sensor card is not reading still takes the verified answer', async () => {
    const d = dashboard(VERIFIED);
    d.scope.ownerSensorRereadRef.current = null;
    await d.request();
    expect(d.state.toasts).toEqual(['Your venue is verified.']);
    expect(d.state.profile.verification_status).toBe('verified');
  });

  test('a request left waiting reads nothing again and keeps what the feed said', async () => {
    const d = dashboard(WAITING);
    await d.request();
    expect(d.state.profile.verification_status).toBe('pending');
    expect(d.getIncomingFlocks).not.toHaveBeenCalled();
    expect(d.scope.loadVenueEvents).not.toHaveBeenCalled();
    expect(d.scope.loadVenueReviews).not.toHaveBeenCalled();
    expect(d.scope.ownerSensorRereadRef.current).not.toHaveBeenCalled();
    expect(d.state.loaded.incomingFlocks).toBe(true);
    expect(d.state.errors.incomingFlocksUnverified).toBe(true);
  });

  test('a feed answer from before the verification, landing first, leaves the feed loading', async () => {
    const d = dashboard(VERIFIED);
    d.loadIncomingFlocks();
    await d.request();
    expect(d.feed).toHaveLength(2);
    d.feed[0](REFUSED_FEED);
    await flush();
    expect(d.state.loaded.incomingFlocks).toBe(false);
    expect(d.state.errors.incomingFlocksUnverified).toBe(false);
    d.feed[1]({ flocks: [{ id: 7 }] });
    await flush();
    expect(d.state.loaded.incomingFlocks).toBe(true);
    expect(d.state.flocks).toEqual([{ id: 7 }]);
  });

  test('and landing last, it does not bring the refusal back', async () => {
    const d = dashboard(VERIFIED);
    d.loadIncomingFlocks();
    await d.request();
    d.feed[1]({ flocks: [{ id: 7 }] });
    await flush();
    d.feed[0](REFUSED_FEED);
    await flush();
    expect(d.state.loaded.incomingFlocks).toBe(true);
    expect(d.state.errors.incomingFlocksUnverified).toBe(false);
    expect(d.state.flocks).toEqual([{ id: 7 }]);
  });

  test('a forecast Try again still out when the verification lands is not drawn over the loading line', async () => {
    const d = dashboard(VERIFIED);
    const asked = [];
    lift(TRY_AGAIN, {
      setVenueIntel: d.set('intel'),
      getVenueIntelligence: () => new Promise((resolve) => { asked.push(resolve); }),
      intelFailure: () => ({ available: false }),
      venueIntelSeqRef: d.scope.venueIntelSeqRef,
    });
    await d.request();
    expect(d.state.intel).toBeNull();
    asked[0](unverifiedPayload(UNREQUESTED_REASON));
    await flush();
    expect(d.state.intel).toBeNull();
  });
});
