/** The verification request — the way out of a dead end. */

const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, screen, waitFor } = require('@testing-library/react');

const VenueInsightCards = require('../components/VenueInsightCards').default;

const SRC_DIR = path.resolve(__dirname, '..');
const APP_SRC = fs.readFileSync(path.join(SRC_DIR, 'App.js'), 'utf8')
  + fs.readFileSync(path.join(SRC_DIR, 'screens', 'VenueDashboard.js'), 'utf8');
const API_SRC = fs.readFileSync(path.join(SRC_DIR, 'services', 'api.js'), 'utf8');
const CARDS_SRC = fs.readFileSync(path.join(SRC_DIR, 'components', 'VenueInsightCards.js'), 'utf8');

// The server's own sentences, copied from backend/utils/verificationCopy.js and
// routes/venueProfile.js. If these drift, the copy pin below is what notices.
const UNREQUESTED_REASON = 'Not verified yet. Request verification and we confirm you own this venue by hand. Forecasts turn on once that clears.';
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

  test('the card takes no verification props and keeps no verification state', () => {
    // The whole path (prop, state, callback, button) is gone, not just unwired.
    expect(CARDS_SRC).not.toContain('onRequestVerification');
    expect(CARDS_SRC).not.toContain('verificationStatus');
    expect(CARDS_SRC).not.toMatch(/verifyNote|verifyBusy|verifyError/);
    expect(CARDS_SRC).not.toContain('Request verification');
  });
});

describe('The wiring behind the button', () => {
  test('api.js POSTs the owner request to the route the server serves', () => {
    expect(API_SRC).toMatch(/export async function requestVenueVerification\(\)/);
    expect(API_SRC).toMatch(/'\/api\/venue-profile\/request-verification',\s*\{\s*method:\s*'POST'\s*\}/);
  });

  test('App.js keeps the un-requested headline and adds the pending one', () => {
    expect(APP_SRC).toContain('"Your venue isn\'t verified yet"');
    expect(APP_SRC).toContain("'Verification requested'");
    expect(APP_SRC).toContain("venueProfile?.verification_status === 'pending'");
  });

  test('App.js gates its button on the request not already being in', () => {
    const button = APP_SRC.match(/\{venueIntel\.unverified && !venueVerificationPending[\s\S]{0,900}?Request verification/);
    expect(button).not.toBeNull();
  });

  test('one surface presses the handler on Analytics: the Roost card cannot duplicate it', () => {
    expect(APP_SRC).not.toContain('onRequestVerification=');
    expect(APP_SRC).toContain('onClick={handleRequestVerification}');
    const dash = fs.readFileSync(path.join(SRC_DIR, 'screens', 'VenueDashboard.js'), 'utf8');
    expect(dash).not.toContain('requestVerificationNow');
  });

  const DASH_SRC = fs.readFileSync(path.join(SRC_DIR, 'screens', 'VenueDashboard.js'), 'utf8');

  test('one helper renders the ask, and more than one surface calls it', () => {
    expect(DASH_SRC).toContain('const renderVerificationAsk = ()');
    const callSites = DASH_SRC.match(/renderVerificationAsk\(\)/g) || [];
    // The definition is not a call site; three or more real ones means the
    // control cannot be lost again by locking a single tab.
    expect(callSites.length).toBeGreaterThanOrEqual(3);
  });

  test('the settings tab carries it, because no tier gates settings', () => {
    const settings = DASH_SRC.slice(DASH_SRC.indexOf("venueTab === 'settings'"));
    expect(settings.slice(0, 3000)).toContain('{renderVerificationAsk()}');
  });

  test('the analytics copy of it appears only where the intel card is locked away', () => {
    // Both reads come from the same `can` object, so the two copies of the
    // button can never be on the tab at once.
    expect(DASH_SRC).toContain('venueBusyNow.unverified && !can.analytics && renderVerificationAsk()');
  });

  test('the sentence is said once on Analytics: the live-number card and the questions box defer to the intel card', () => {
    // Where the intel card is not on screen (no analytics tier yet, tier unknown), the
    // live-number card keeps the server's sentence.
    expect(DASH_SRC).toContain('venueBusyNow.unverified && can.analytics && tierKnown && venueIntel?.unverified');
    expect(DASH_SRC).toContain("'Your live number opens once your venue is verified.'");
    expect(DASH_SRC).toContain("unverifiedNote={venueIsVerified ? null : 'Questions open once your venue is verified.'}");
  });

  test('an unverified venue is not offered a reply the server refuses', () => {
    // POST /api/venue-dashboard/reviews/:id/reply answers 403 for an unverified claim,
    // because a reply is published as the business.
    expect(DASH_SRC).toContain('{!review.replied && venueIsVerified && replyingToReview !== review.id && (');
  });

  test('the label is exactly Request verification, and no turnaround time is promised', () => {
    for (const src of [APP_SRC, CARDS_SRC]) {
      // No "within N days" / "in 24 hours" style promise anywhere near the flow.
      expect(src).not.toMatch(/within \d+\s*(business\s*)?(hours?|days?)/i);
      expect(src).not.toMatch(/\d+\s*[-–]?\s*\d*\s*business days/i);
    }
    // No em dash in what either file renders.
    expect(CARDS_SRC.includes('—')).toBe(false);
  });
});

describe('A request the server settles at once', () => {
  const APP_ONLY = fs.readFileSync(path.join(SRC_DIR, 'App.js'), 'utf8').replace(/\r\n/g, '\n');
  const DASH = fs.readFileSync(path.join(SRC_DIR, 'screens', 'VenueDashboard.js'), 'utf8').replace(/\r\n/g, '\n');
  const handler = APP_ONLY.slice(APP_ONLY.indexOf('const requestVerificationNow = async () => {'), APP_ONLY.indexOf('const handleRequestVerification = async () => {'));

  test('a verified answer is said in a toast and leaves no pending note behind', () => {
    expect(handler).toContain("const verifiedNow = res?.verification_status === 'verified';");
    expect(handler).toContain('setVerificationRequestNote(verifiedNow ? null : (res?.message || null));');
    expect(handler).toContain("showToast(res?.message || 'Your venue is verified.');");
    expect(handler).toContain('verification_requested_at: verifiedNow ? null : (res?.verification_requested_at ?? prev.verification_requested_at),');
  });

  test('what the tab read while unverified goes, and the reads run again on the new status', () => {
    for (const drop of ['setVenueIntel(null);', 'setVenueBusyNow(null);', 'setVenueStrip(null);', 'setVenueThisWeek(null);']) {
      expect(handler).toContain(drop);
    }
    // Dropped before the profile says verified, so no render pairs the new status with an old refusal.
    expect(handler.indexOf('setVenueIntel(null);')).toBeLessThan(handler.indexOf('setVenueProfile('));
    expect(APP_ONLY).toContain('}, [venueTab, venueProfile?.google_place_id, venueProfile?.verification_status, venueTier, venueTierKnown]);');
  });

  test("Roost's cards and questions mount again when the venue's verified state changes", () => {
    expect(DASH).toMatch(/<VenueInsightCards\n\s*key=\{venueIsVerified \? 'cards-verified' : 'cards-unverified'\}\n\s*fetchCards=\{getVenueAdvisorCards\}/);
    expect(DASH).toContain("<VenueAdvisorChat key={venueIsVerified ? 'questions-verified' : 'questions-unverified'} fetchQuestions={getAdvisorQuestions}");
  });

  // Drawn for real in venueRoostBoxesOneEach.test.js: neighbours sharing a key pile up on screen.
  test('the two boxes never share a key', () => {
    const keyed = [...DASH.matchAll(/key=\{venueIsVerified \? '([^']+)' : '([^']+)'\}/g)].flatMap((m) => [m[1], m[2]]);
    expect(keyed).toHaveLength(4);
    expect(new Set(keyed).size).toBe(4);
  });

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
