/**
 * A PLAN FOR ONE PERSON BECOMES A DIRECT MESSAGE, AND THE PLAN GOES WITH IT.
 *
 * Start a flock with exactly one person picked has opened that person's thread
 * instead of making a flock since 2026-08, and the screen says so before the
 * tap (planLifecycleAndVenueTruth.test.js, "picking exactly one person"). What
 * it opened was an empty thread: the name typed, the day and hour chosen and
 * the venue picked all stayed on the form, and the person had to type the plan
 * again into the chat. Since 2026-12-15 the plan is said in the thread.
 *
 * Six things are held here:
 *
 *   1. WHAT IS SAID (lib/planAsDm.js): the name and the time as one line, the
 *      venue as the card every other "share a place" door posts, a picked time
 *      on its own, and nothing at all for a form nothing was chosen on.
 *   2. THE SCREEN (screens/CreateScreen.js, rendered for real): one person
 *      picked opens the thread and hands the plan over, with or without a
 *      name, makes no flock, clears nothing itself, and reads the venue back
 *      before the tap.
 *   3. THE TAP (lib/planAsDm.js tapPlanHandOff, and App.js sendPlanToDm
 *      lifted by source and run): the first message goes, under an id that the
 *      plan keeps, and the same plan tapped again finishes or retries the
 *      first instead of being said twice, stored or not.
 *   4. THE REST (advancePlanHandOffs, and the App.js effects that run it):
 *      each next message goes when the one before it is stored, for every plan
 *      still going, and the form is cleared once its own plan is stored, the
 *      person has not been back to it and nothing on it has changed.
 *   5. THE ROW (App.js, the DM echo): a stored row says which send it was.
 *   6. THE FIRST READ (App.js mergeHistory): a new thread's opening read, which
 *      answers "nothing yet", no longer takes the first message off the screen.
 *
 * HOW TO RUN
 *   cd frontend && CI=true npx react-scripts test --watchAll=false --testPathPattern onePersonPlanBecomesDm
 */
const React = require('react');
const fs = require('fs');
const path = require('path');
const { render, screen, fireEvent, act, cleanup } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  createFlock: jest.fn(),
  createFlockInviteLink: jest.fn(),
  sendMessage: jest.fn(),
}));
jest.mock('../services/haptics', () => ({ hapticSuccess: jest.fn() }));
jest.mock('../components/ui/BirdieBird', () => {
  const Stub = () => null;
  return { __esModule: true, default: Stub, BirdieStill: Stub, BirdNote: Stub, WARM_BIRD: {} };
});

const api = require('../services/api');
const CreateScreen = require('../screens/CreateScreen').default;
const {
  PLAN_FORM_FIELDS, advancePlanHandOffs, forgetRetractedPlans, formUntouched, planDmSends, planFormReopened,
  planHandOffStep, planSignature, tapPlanHandOff, venueCardFor,
} = require('../lib/planAsDm');
const { localeTime, localeDate, localeDateTime } = require('../lib/localeFormat');

const read = (...p) => fs.readFileSync(path.join(__dirname, ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('..', 'App.js');
const CREATE_SRC = read('..', 'screens', 'CreateScreen.js');

afterEach(() => { cleanup(); jest.restoreAllMocks(); });
beforeEach(() => jest.clearAllMocks());

// ═══════════════════════════════════════════════════════════════════════════
// 1. What is said
// ═══════════════════════════════════════════════════════════════════════════

const KOME = {
  name: 'Kome', addr: '12 Main St', place_id: 'p-kome', photo_url: '/api/venues/photo?ref=abc',
  rating: 4.6, price_level: 2, types: ['sushi_restaurant'], crowd: 40, lat: 40.6, lng: -75.4,
};

describe('what a one-person plan says in the thread', () => {
  test('a name and a time are one line, and a venue is the card after it', () => {
    const sends = planDmSends({ name: '  Friday dinner ', when: 'Friday, Dec 18 at 8:00 PM', venue: KOME });
    expect(sends).toHaveLength(2);
    expect(sends[0]).toEqual({ text: 'Friday dinner · Friday, Dec 18 at 8:00 PM', message_type: 'text', venue_data: null });
    expect(sends[1].message_type).toBe('venue_card');
    expect(sends[1].text).toBe('Check out Kome!');
    expect(sends[1].venue_data).toEqual({
      name: 'Kome', addr: '12 Main St', place_id: 'p-kome', photo_url: '/api/venues/photo?ref=abc',
      rating: 4.6, stars: 4.6, price: '$$', price_level: 2, type: 'Sushi Restaurant', category: null,
      crowd: 40, lat: 40.6, lng: -75.4,
    });
  });

  test('a name with no venue is the line alone', () => {
    expect(planDmSends({ name: 'Sushi', when: 'Tuesday, Dec 15 at 9:00 PM', venue: null }))
      .toEqual([{ text: 'Sushi · Tuesday, Dec 15 at 9:00 PM', message_type: 'text', venue_data: null }]);
  });

  test('a venue with no name still says when, then the place', () => {
    const sends = planDmSends({ name: '', when: 'Tuesday, Dec 15 at 9:00 PM', venue: KOME });
    expect(sends.map((s) => s.message_type)).toEqual(['text', 'venue_card']);
    expect(sends[0].text).toBe('Tuesday, Dec 15 at 9:00 PM');
  });

  test('a day or an hour the person picked is said, on its own if it is all there is', () => {
    expect(planDmSends({ name: '', when: 'Wednesday, Dec 16 at 7:00 PM', venue: null, whenChosen: true }))
      .toEqual([{ text: 'Wednesday, Dec 16 at 7:00 PM', message_type: 'text', venue_data: null }]);
  });

  test('nothing chosen says nothing: the day and hour are then only where the form starts', () => {
    expect(planDmSends({ name: '   ', when: 'Tuesday, Dec 15 at 9:00 PM', venue: null })).toEqual([]);
    expect(planDmSends({ name: '', when: 'Tuesday, Dec 15 at 9:00 PM', venue: null, whenChosen: false })).toEqual([]);
    expect(planDmSends({ name: '', when: 'Tuesday, Dec 15 at 9:00 PM', venue: { place_id: 'nameless' } })).toEqual([]);
    expect(planDmSends()).toEqual([]);
  });

  test('the card is value for value the one Start a flock posts into a new flock', () => {
    // The flock path builds its card inline. These are its own lines, cut out
    // of the screen and run on the same venue, so a field that is added there,
    // or worked out differently there, fails this.
    const fields = CREATE_SRC.slice(CREATE_SRC.indexOf('const capturedVenue = selectedVenueForCreate;'), CREATE_SRC.indexOf('const invitedIds = '));
    const inline = CREATE_SRC.slice(CREATE_SRC.indexOf('const venueCardData = {'), CREATE_SRC.indexOf('const venueCardTempId'));
    expect(fields).toMatch(/const venueLng = /);
    expect(inline).toMatch(/crowd:/);
    // eslint-disable-next-line no-new-func
    const flockCard = new Function('selectedVenueForCreate', 'flockFriends', `${fields}\n${inline}\nreturn venueCardData;`);
    const venues = [
      KOME,
      { name: 'Corvid', formatted_address: '9 Elm', stars: 4, type: 'Cafe', category: 'coffee', crowd: 'busy', location: { latitude: 1.5, longitude: 2.5 } },
      { name: 'Plain' },
      { name: 'Hall', addr: '1 Fair St', types: ['event_venue', 'bar'], price_level: 3, rating: 0 },
      // Both spellings of a field at once: which one wins has to match too.
      { name: 'Both', addr: 'Short St', formatted_address: '1 Short St, Easton, PA', rating: 4.1, stars: 3, type: 'Bar', types: ['night_club'], lat: 9, lng: 8, location: { latitude: 1, longitude: 2 } },
    ];
    for (const venue of venues) expect(venueCardFor(venue)).toEqual(flockCard(venue, []));
    expect(Object.keys(venueCardFor(KOME)).length).toBeGreaterThan(10);
  });

  test('a venue seen through the other spellings of its fields', () => {
    const card = venueCardFor({ name: 'Corvid', formatted_address: '9 Elm', stars: 4, type: 'Cafe', location: { latitude: 1.5, longitude: 2.5 } });
    expect(card).toMatchObject({ name: 'Corvid', addr: '9 Elm', rating: 4, stars: 4, price: null, type: 'Cafe', crowd: null, lat: 1.5, lng: 2.5, place_id: null });
    expect(venueCardFor(null)).toBeNull();
    expect(venueCardFor({ place_id: 'x' })).toBeNull();
  });

  test('the same plan for the same person is one signature, and anything else is another', () => {
    const plan = { name: 'Friday dinner', when: 'Friday, Dec 18 at 8:00 PM', venue: KOME };
    const sig = planSignature(8, planDmSends(plan));
    expect(planSignature(8, planDmSends({ ...plan, venue: { ...KOME } }))).toBe(sig);
    expect(planSignature('8', planDmSends(plan))).toBe(sig);
    expect(planSignature(9, planDmSends(plan))).not.toBe(sig);
    expect(planSignature(8, planDmSends({ ...plan, name: 'Saturday dinner' }))).not.toBe(sig);
    expect(planSignature(8, planDmSends({ ...plan, when: 'Friday, Dec 18 at 9:00 PM' }))).not.toBe(sig);
    expect(planSignature(8, planDmSends({ ...plan, venue: null }))).not.toBe(sig);
    expect(planSignature(8, planDmSends({ ...plan, venue: { ...KOME, place_id: 'p-other' } }))).not.toBe(sig);
    // Two places with one name and no place id, which is what a venue from an
    // event is: the address is what tells them apart.
    const fair = { name: 'Town Hall', addr: '1 Fair St' };
    expect(planSignature(8, planDmSends({ ...plan, venue: fair })))
      .not.toBe(planSignature(8, planDmSends({ ...plan, venue: { ...fair, addr: '40 Mill Rd' } })));
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 2. The screen
// ═══════════════════════════════════════════════════════════════════════════

const PARAMS = (() => {
  const start = CREATE_SRC.indexOf('export default function CreateScreen({');
  const block = CREATE_SRC.slice(start, CREATE_SRC.indexOf('}) {', start));
  return [...block.matchAll(/^\s+([A-Za-z_]\w*),/gm)].map((m) => m[1]);
})();

const Stub = () => null;
const Toggle = ({ on, onChange, label }) => (
  React.createElement('button', { role: 'switch', 'aria-checked': !!on, 'aria-label': label, onClick: onChange })
);
const ANA = { id: 2, name: 'Ana Reyes', profile_image_url: 'https://img.test/ana.jpg' };
const BEN = { id: 3, name: 'Ben' };
const AT = new Date('2026-12-18T20:00:00');
const WHEN_LONG = AT.toLocaleString([], { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function props(overrides = {}) {
  const out = {};
  for (const name of PARAMS) {
    out[name] = /^(set|send|handle|show|start|persist|open|on[A-Z])/.test(name) ? jest.fn() : undefined;
  }
  return {
    ...out,
    DialogBehavior: Stub,
    ListSkeleton: Stub,
    SearchInputLocal: Stub,
    Toggle,
    formatEventTime: () => 'Fri 8:00 PM',
    isServerId: () => true,
    resolveEventTime: () => AT,
    authUser: { id: 1, name: 'Ren' },
    colors: {},
    styles: {},
    emailConfirmLine: null,
    flockBudgetContext: 'dinner',
    flockCashPool: false,
    flockGhostMode: true,
    flockDate: 'Tonight',
    flockTime: '8 PM',
    flockFriends: [ANA],
    flockName: 'Friday dinner',
    flockNameError: '',
    inviteResults: [],
    inviteSearch: '',
    inviteSearchError: '',
    inviteSearching: false,
    isLoading: false,
    needsEmailVerification: () => false,
    newlyCreatedFlockRef: { current: null },
    selectedVenueForCreate: null,
    suggestedUsers: [],
    ...overrides,
  };
}

const tapMessage = async () => {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^\s*Message Ana\s*$/ })); });
};

describe('Start a flock with exactly one person picked', () => {
  test('the screen takes the hand-off as a prop, and App.js gives it one', () => {
    expect(PARAMS).toEqual(expect.arrayContaining(['startNewDmWithUser', 'sendPlanToDm']));
    const propsBlock = APP.slice(APP.indexOf('const createScreenProps = {'), APP.indexOf('<CreateScreen {...createScreenProps} />'));
    expect(propsBlock).toMatch(/^\s+sendPlanToDm,$/m);
  });

  test('opens the thread and hands it the name, the time and the venue', async () => {
    const p = props({ selectedVenueForCreate: KOME });
    render(React.createElement(CreateScreen, p));
    await tapMessage();

    expect(p.startNewDmWithUser).toHaveBeenCalledTimes(1);
    expect(p.startNewDmWithUser).toHaveBeenCalledWith({ id: 2, name: 'Ana Reyes', profile_image_url: 'https://img.test/ana.jpg' });
    expect(p.sendPlanToDm).toHaveBeenCalledTimes(1);
    expect(p.sendPlanToDm).toHaveBeenCalledWith(2, { name: 'Friday dinner', when: WHEN_LONG, venue: KOME, whenChosen: true });
    // The thread is opened before anything is sent into it.
    expect(p.startNewDmWithUser.mock.invocationCallOrder[0]).toBeLessThan(p.sendPlanToDm.mock.invocationCallOrder[0]);
    // And what that hand-off turns into is the plan, in words and a card.
    expect(planDmSends(p.sendPlanToDm.mock.calls[0][1]).map((s) => s.text))
      .toEqual([`Friday dinner · ${WHEN_LONG}`, 'Check out Kome!']);
  });

  test('makes no flock, and clears nothing on the way', async () => {
    const p = props();
    render(React.createElement(CreateScreen, p));
    await tapMessage();
    expect(api.createFlock).not.toHaveBeenCalled();
    expect(p.setIsLoading).not.toHaveBeenCalled();
    for (const setter of ['setFlockName', 'setFlockFriends', 'setSelectedVenueForCreate', 'setInviteSearch', 'setInviteResults']) {
      expect(p[setter]).not.toHaveBeenCalled();
    }
  });

  test('does not ask for a flock name: the button said Message', async () => {
    // Tonight at 9 PM is where the form starts, so nothing here was chosen.
    const p = props({ flockName: '   ', flockTime: '9 PM' });
    render(React.createElement(CreateScreen, p));
    await tapMessage();
    expect(p.showToast).not.toHaveBeenCalled();
    expect(p.setFlockNameError.mock.calls.filter((c) => c[0])).toEqual([]);
    expect(p.startNewDmWithUser).toHaveBeenCalledTimes(1);
    // The hand-off still happens; with nothing chosen it says nothing.
    expect(p.sendPlanToDm).toHaveBeenCalledWith(2, { name: '', when: WHEN_LONG, venue: null, whenChosen: false });
    expect(planDmSends(p.sendPlanToDm.mock.calls[0][1])).toEqual([]);
  });

  test('a day or an hour moved off where the form starts is handed over as chosen', async () => {
    for (const moved of [{ flockDate: 'Tomorrow', flockTime: '9 PM' }, { flockDate: 'Tonight', flockTime: '7 PM' }]) {
      const p = props({ flockName: '', ...moved });
      render(React.createElement(CreateScreen, p));
      await tapMessage();
      expect(p.sendPlanToDm).toHaveBeenCalledWith(2, { name: '', when: WHEN_LONG, venue: null, whenChosen: true });
      expect(planDmSends(p.sendPlanToDm.mock.calls[0][1]).map((s) => s.text)).toEqual([WHEN_LONG]);
      cleanup();
    }
    // "Where the form starts" is App.js's to decide; the screen reads it off
    // by value, so the two have to say the same thing.
    expect(APP).toMatch(/const \[flockDate, setFlockDate\] = useState\('Tonight'\);/);
    expect(APP).toMatch(/const \[flockTime, setFlockTime\] = useState\('9 PM'\);/);
    expect(CREATE_SRC).toMatch(/const whenChosen = flockDate !== 'Tonight' \|\| flockTime !== '9 PM';/);
  });

  test('a "name your flock" line from an earlier tap goes when one person is picked', () => {
    const one = props({ flockName: '', flockNameError: 'Give the flock a name so your friends know what they are saying yes to.' });
    render(React.createElement(CreateScreen, one));
    expect(one.setFlockNameError).toHaveBeenCalledWith('');
    cleanup();
    // A flock still has to be named, so for two people the line stays.
    const two = props({ flockName: '', flockFriends: [ANA, BEN], flockNameError: 'Give the flock a name so your friends know what they are saying yes to.' });
    render(React.createElement(CreateScreen, two));
    expect(two.setFlockNameError).not.toHaveBeenCalled();
  });

  test('a flock still needs its name', async () => {
    const p = props({ flockName: '', flockFriends: [ANA, BEN] });
    render(React.createElement(CreateScreen, p));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Create flock/ })); });
    expect(p.showToast).toHaveBeenCalledWith('Name your flock first', 'error');
    expect(api.createFlock).not.toHaveBeenCalled();
    expect(p.sendPlanToDm).not.toHaveBeenCalled();
  });

  test('the read-back names the venue for a direct message too', () => {
    render(React.createElement(CreateScreen, props({ selectedVenueForCreate: KOME })));
    const line = screen.getByText((_, node) => node.tagName === 'SPAN' && node.textContent === 'Just Ana Reyes at Kome');
    expect(line).toBeTruthy();
    // "venue by vote" is a flock's sentence: nothing votes in a thread of two.
    cleanup();
    render(React.createElement(CreateScreen, props()));
    expect(screen.getByText((_, node) => node.tagName === 'SPAN' && node.textContent === 'Just Ana Reyes')).toBeTruthy();
    expect(screen.queryByText(/venue by vote/)).toBeNull();
  });

  test('two people are still a flock, and no plan goes to a thread', async () => {
    api.createFlock.mockResolvedValue({ flock: { id: 77, name: 'Friday dinner', creator_id: 1, event_time: AT.toISOString() }, invited_user_ids: [2, 3] });
    api.createFlockInviteLink.mockResolvedValue({ url: 'https://flock.test/i/abc' });
    const p = props({ flockFriends: [ANA, BEN] });
    render(React.createElement(CreateScreen, p));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Create flock/ })); });
    expect(api.createFlock).toHaveBeenCalledTimes(1);
    expect(p.startNewDmWithUser).not.toHaveBeenCalled();
    expect(p.sendPlanToDm).not.toHaveBeenCalled();
  });

  test('a made flock puts the day and hour back where the form starts, so they are not read as picked next time', async () => {
    api.createFlock.mockResolvedValue({ flock: { id: 77, name: 'Friday dinner', creator_id: 1, event_time: AT.toISOString() }, invited_user_ids: [2, 3] });
    api.createFlockInviteLink.mockResolvedValue({ url: 'https://flock.test/i/abc' });
    const p = props({ flockFriends: [ANA, BEN], flockDate: 'Tomorrow', flockTime: '7 PM' });
    render(React.createElement(CreateScreen, p));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Create flock/ })); });
    expect(p.setFlockDate.mock.calls).toEqual([['Tonight']]);
    expect(p.setFlockTime.mock.calls).toEqual([['9 PM']]);
  });

  test('and a flock that was not made gets its day and hour back with everything else', async () => {
    api.createFlock.mockRejectedValue(new Error('offline'));
    const p = props({ flockFriends: [ANA, BEN], flockDate: 'Tomorrow', flockTime: '7 PM' });
    render(React.createElement(CreateScreen, p));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Create flock/ })); });
    expect(p.setFlockDate.mock.calls).toEqual([['Tonight'], ['Tomorrow']]);
    expect(p.setFlockTime.mock.calls).toEqual([['9 PM'], ['7 PM']]);
    expect(p.setFlockName).toHaveBeenLastCalledWith('Friday dinner');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Lifting App.js: it is the whole app and cannot be imported, so the pieces
// under test are cut out of its source by name and run.
// ═══════════════════════════════════════════════════════════════════════════

/* A statement, from `start` to the `;` that closes it, skipping strings and
   comments. `from` is where the bracket matching begins. */
function statement(start, from) {
  let i = from;
  let depth = 0;
  while (i < APP.length) {
    const ch = APP[i];
    const next = APP[i + 1];
    if (ch === '/' && next === '/') { i = APP.indexOf('\n', i); continue; }
    if (ch === '/' && next === '*') { i = APP.indexOf('*/', i + 2) + 2; continue; }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i += 1;
      while (i < APP.length) {
        if (APP[i] === '\\') { i += 2; continue; }
        if (APP[i] === quote) { i += 1; break; }
        i += 1;
      }
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
    else if (ch === ';' && depth === 0) return APP.slice(start, i + 1);
    i += 1;
  }
  throw new Error('unterminated statement');
}
function hookCall(opening) {
  const start = APP.indexOf(opening);
  if (start === -1) throw new Error(`App.js has no \`${opening}\``);
  return statement(start, APP.indexOf('(', start));
}
function moduleConst(name) {
  const start = APP.search(new RegExp(`^const ${name} = `, 'm'));
  if (start === -1) throw new Error(`no module-scope \`const ${name} =\` in App.js`);
  return statement(start, APP.indexOf('=', start) + 1);
}
function run(src, scope) {
  // eslint-disable-next-line no-new-func
  return new Function(...Object.keys(scope), src)(...Object.values(scope));
}

const IDS = ['c-test-1', 'c-test-2'];
const bubble = (clientId, over = {}) => ({ id: `temp-${clientId}`, sender: 'You', text: 'x', clientId, pending: true, ...over });
const storedRow = (clientId, id) => ({ id, sender: 'You', text: 'x', clientId });
const failedBubble = (clientId) => bubble(clientId, { pending: false, failed: true });

// ═══════════════════════════════════════════════════════════════════════════
// 3. The tap
// ═══════════════════════════════════════════════════════════════════════════

const PLAN = { name: 'Friday dinner', when: 'Friday, Dec 18 at 8:00 PM', venue: KOME };
const OTHER = { name: 'Saturday lunch', when: 'Saturday, Dec 19 at 1:00 PM', venue: KOME };
const FORM = { flockName: 'Friday dinner', flockFriends: [{ id: 8 }], flockDate: 'Tonight', flockTime: '8 PM', selectedVenueForCreate: KOME, inviteSearch: '', flockCashPool: false, flockBudgetContext: 'dinner', flockGhostMode: true };
const T0 = 1_800_000_000_000;

/* The list of plans handed off, and a tap on it. `at` is seconds after T0. */
function handOffs() {
  const list = [];
  let n = 0;
  const newId = () => { n += 1; return `c-test-${n}`; };
  const tap = (at, { userId = 8, plan = PLAN, messages = [], form = FORM, retractions = null } = {}) => tapPlanHandOff(list, {
    userId, sends: planDmSends(plan), form, messages, now: T0 + at * 1000, newId, retractions,
  });
  return { list, tap };
}
const NOTHING = { send: null, retry: null, clearForm: false };
const linePayload = (clientId, text = 'Friday dinner · Friday, Dec 18 at 8:00 PM') => ({
  text, message_type: 'text', venue_data: null, image_url: null, reply_to_id: null, reply_to: null, client_id: clientId,
});

describe('the tap (tapPlanHandOff)', () => {
  test('sends the first message only, under an id the plan keeps', () => {
    const h = handOffs();
    expect(h.tap(0)).toEqual({ ...NOTHING, send: linePayload('c-test-1') });
    expect(h.list).toHaveLength(1);
    expect(h.list[0]).toMatchObject({ userId: 8, ids: IDS, started: 1, confirmed: 0, done: false, returned: false });
    expect(h.list[0].sends.map((s) => s.message_type)).toEqual(['text', 'venue_card']);
    expect(h.list[0].form).toBe(FORM);
  });

  test('a form with nothing chosen sends nothing and remembers nothing', () => {
    const h = handOffs();
    expect(h.tap(0, { plan: { name: '', when: 'Tuesday, Dec 15 at 9:00 PM', venue: null } })).toEqual(NOTHING);
    expect(h.list).toEqual([]);
    expect(tapPlanHandOff([], { userId: null, sends: planDmSends(PLAN), now: T0, newId: () => 'x' })).toEqual(NOTHING);
  });

  test('two taps inside a second are one tap', () => {
    const h = handOffs();
    h.tap(0);
    expect(h.tap(0.3)).toEqual(NOTHING);
    expect(h.list).toHaveLength(1);
  });

  test('the same plan tapped again while the first is on its way says nothing new', () => {
    const h = handOffs();
    h.tap(0);
    expect(h.tap(5, { messages: [bubble('c-test-1')] })).toEqual(NOTHING);
    expect(h.list).toHaveLength(1);
    expect(h.list[0].ids).toEqual(IDS);
  });

  test('back to the form and tapped again inside that second: nothing is sent twice, and the form is still done with once the plan lands', () => {
    const h = handOffs();
    h.tap(0);
    planFormReopened(h.list);
    expect(h.tap(0.8)).toEqual(NOTHING);
    const stored = [storedRow('c-test-1', 41), storedRow('c-test-2', 42)];
    h.list[0].started = 2;
    expect(advancePlanHandOffs(h.list, [{ userId: 8, messages: stored }], FORM)).toEqual({ sends: [], clearForm: true });
  });

  test('a plan stored inside that second, its form kept: the tap clears the form', () => {
    const h = handOffs();
    h.tap(0);
    planFormReopened(h.list);
    const stored = [storedRow('c-test-1', 41), storedRow('c-test-2', 42)];
    h.list[0].started = 2;
    expect(advancePlanHandOffs(h.list, [{ userId: 8, messages: stored }], FORM)).toEqual({ sends: [], clearForm: false });
    expect(h.tap(0.8, { messages: stored })).toEqual({ ...NOTHING, clearForm: true });
  });

  test('tapped again after it was refused, it retries that bubble and makes no second copy', () => {
    const h = handOffs();
    h.tap(0);
    const refused = failedBubble('c-test-1');
    // The thread's own retry takes the failed bubble down and sends it again
    // under the id it carries, which the server stores once.
    expect(h.tap(20, { messages: [refused] })).toEqual({ ...NOTHING, retry: refused });
    expect(h.list[0].ids).toEqual(IDS);
    expect(hookCall('  const retryFailedDm = useCallback(')).toMatch(/client_id: failedMsg\.clientId \|\| null,/);
  });

  test('tapped again after its bubble was removed, it goes again under the same id', () => {
    const h = handOffs();
    h.tap(0);
    expect(h.tap(20, { messages: [] })).toEqual({ ...NOTHING, send: linePayload('c-test-1') });
  });

  test('tapped again with the line stored and the card refused, only the card is retried', () => {
    const h = handOffs();
    h.tap(0);
    h.list[0].started = 2; // the card was sent when the line was stored
    const refused = failedBubble('c-test-2');
    expect(h.tap(20, { messages: [storedRow('c-test-1', 41), refused] })).toEqual({ ...NOTHING, retry: refused });
  });

  test('tapped again when all of it is already in the thread, it sends nothing and the form is done with', () => {
    const h = handOffs();
    h.tap(0);
    h.list[0].started = 2;
    expect(h.tap(20, { messages: [storedRow('c-test-1', 41), storedRow('c-test-2', 42)] })).toEqual({ ...NOTHING, clearForm: true });
    expect(h.list).toEqual([]);
  });

  test('a plan stored while its form was kept is still known: the same form tapped again is not said twice', () => {
    // The person was back on the form when the plan was stored, so the form
    // stayed. The plan used to be forgotten at that point, and this tap sent
    // the whole of it again under new ids.
    const h = handOffs();
    h.tap(0);
    planFormReopened(h.list);
    const stored = [storedRow('c-test-1', 41), storedRow('c-test-2', 42)];
    h.list[0].started = 2;
    expect(advancePlanHandOffs(h.list, [{ userId: 8, messages: stored }], FORM)).toEqual({ sends: [], clearForm: false });
    expect(h.list).toHaveLength(1);
    expect(h.list[0].done).toBe(true);
    // Later, with the thread showing a newer page that no longer has them.
    expect(h.tap(600, { messages: [] })).toEqual({ ...NOTHING, clearForm: true });
    expect(h.list).toEqual([]);
  });

  test('a stored plan whose line was unsent since is not in the thread: the same form tapped again says it again', () => {
    // Stored while the person was back on the form, so the form and the plan
    // were both kept. Then the line was unsent. This tap used to answer "all
    // of it is there", send nothing and clear the form, and the plan was then
    // in neither place.
    const h = handOffs();
    h.tap(0);
    planFormReopened(h.list);
    h.list[0].started = 2;
    const stored = [storedRow('c-test-1', 41), storedRow('c-test-2', 42)];
    advancePlanHandOffs(h.list, [{ userId: 8, messages: stored }], FORM);
    expect(h.list[0].rows).toEqual([41, 42]);
    const unsent = [{ kind: 'dm', messageId: 41, seq: 1 }];
    expect(h.tap(600, { messages: [storedRow('c-test-2', 42)], retractions: unsent }))
      .toEqual({ ...NOTHING, send: linePayload('c-test-3') });
    // A new plan under new ids: a send under an id whose row was unsent is
    // stored with no id on it, and could never be found stored.
    expect(h.list).toHaveLength(1);
    expect(h.list[0]).toMatchObject({ ids: ['c-test-3', 'c-test-4'], rows: [null, null], started: 1, confirmed: 0, done: false });
  });

  test('with the line unsent and the card refused, the tap says the plan again instead of retrying the card alone', () => {
    const h = handOffs();
    h.tap(0);
    h.list[0].started = 2;
    const refused = failedBubble('c-test-2');
    // This read is where the line's row is noted.
    h.tap(20, { messages: [storedRow('c-test-1', 41), refused] });
    expect(h.list[0].rows).toEqual([41, null]);
    // The id arrives as text from a live event and as a number from a read.
    expect(h.tap(40, { messages: [refused], retractions: [{ kind: 'dm', messageId: '41' }] }))
      .toEqual({ ...NOTHING, send: linePayload('c-test-3') });
  });

  test('a message taken back that was none of the plan\'s leaves the plan as it was', () => {
    const h = handOffs();
    h.tap(0);
    planFormReopened(h.list);
    h.list[0].started = 2;
    advancePlanHandOffs(h.list, [{ userId: 8, messages: [storedRow('c-test-1', 41), storedRow('c-test-2', 42)] }], FORM);
    // Another direct message, a flock message that happens to share the
    // number (the two tables count separately), and a block.
    const others = [{ kind: 'dm', messageId: 40 }, { kind: 'flock', messageId: 41 }, { senderId: 8 }];
    expect(h.tap(600, { messages: [], retractions: others })).toEqual({ ...NOTHING, clearForm: true });
  });

  test('a different plan, or the same plan for somebody else, is a new plan with new ids, beside the first', () => {
    const h = handOffs();
    h.tap(0);
    expect(h.tap(20, { plan: { ...PLAN, name: 'Saturday dinner' } }))
      .toEqual({ ...NOTHING, send: linePayload('c-test-3', 'Saturday dinner · Friday, Dec 18 at 8:00 PM') });
    expect(h.tap(40, { userId: 9, plan: { ...PLAN, name: 'Saturday dinner' } }).send.client_id).toBe('c-test-5');
    // None of them is stored yet, so all three are still going, and the form's
    // is the last one tapped.
    expect(h.list.map((x) => [x.userId, x.ids[0]])).toEqual([[8, 'c-test-1'], [8, 'c-test-3'], [9, 'c-test-5']]);
  });

  test('going back to an earlier plan makes it the form\'s again', () => {
    const h = handOffs();
    h.tap(0);
    h.tap(20, { plan: OTHER });
    h.tap(40, { messages: [bubble('c-test-1')] });
    expect(h.list.map((x) => x.ids[0])).toEqual(['c-test-3', 'c-test-1']);
  });

  test('a stored plan kept for its form goes once the form is another plan', () => {
    const h = handOffs();
    h.tap(0);
    h.list[0].done = true;
    h.tap(20, { plan: OTHER });
    expect(h.list.map((x) => x.ids[0])).toEqual(['c-test-3']);
  });

  test('the form is noted again at each tap, and "back on the form" starts over', () => {
    const h = handOffs();
    h.tap(0);
    planFormReopened(h.list);
    expect(h.list[0].returned).toBe(true);
    const later = { ...FORM, flockDate: 'Tomorrow' };
    h.tap(5, { messages: [bubble('c-test-1')], form: later });
    expect(h.list[0].form).toBe(later);
    expect(h.list[0].returned).toBe(false);
  });

  test('a line already seen stored is not looked for again when the thread shows a newer page', () => {
    const h = handOffs();
    h.tap(0);
    h.list[0].started = 2;
    h.list[0].confirmed = 1;
    const refused = failedBubble('c-test-2');
    // The line's row is no longer among the rows: the card is still the one
    // to retry, and the line is not sent again.
    expect(h.tap(20, { messages: [refused] })).toEqual({ ...NOTHING, retry: refused });
  });
});

describe('the tap, wired (App.js sendPlanToDm)', () => {
  function wired({ threads = [] } = {}) {
    const planHandOffsRef = { current: [] };
    const planFormRef = { current: FORM };
    const directMessagesRef = { current: threads };
    const transmitDm = jest.fn();
    const retryFailedDm = jest.fn();
    const clearPlanForm = jest.fn();
    const retractionsRef = { current: { seq: 0, log: [] } };
    let n = 0;
    const sendPlanToDm = run(`${hookCall('  const sendPlanToDm = useCallback(')}\nreturn sendPlanToDm;`, {
      useCallback: (fn) => fn,
      tapPlanHandOff,
      planDmSends,
      newClientId: () => { n += 1; return `c-test-${n}`; },
      planHandOffsRef,
      planFormRef,
      directMessagesRef,
      transmitDm,
      retryFailedDm,
      clearPlanForm,
      retractionsRef,
    });
    return { sendPlanToDm, transmitDm, retryFailedDm, clearPlanForm, planHandOffsRef, directMessagesRef, retractionsRef };
  }
  /* The clock the tap reads, so "a second later" is a line and not a wait. */
  function clock() {
    let now = T0;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    return { later: (ms) => { now += ms; } };
  }

  test('the tap reads the app\'s record of messages taken back, so an unsent plan is said again', () => {
    const c = clock();
    const w = wired();
    w.sendPlanToDm(8, PLAN);
    Object.assign(w.planHandOffsRef.current[0], { started: 2, confirmed: 2, done: true, rows: [41, 42] });
    w.retractionsRef.current.log.push({ kind: 'dm', messageId: 41, seq: 1 });
    c.later(20000);
    w.sendPlanToDm(8, PLAN);
    expect(w.transmitDm).toHaveBeenCalledTimes(2);
    expect(w.transmitDm).toHaveBeenLastCalledWith(8, linePayload('c-test-3'));
    expect(w.clearPlanForm).not.toHaveBeenCalled();
  });

  test('a new thread is not in the mirror yet, and the line goes into it', () => {
    clock();
    const w = wired();
    w.sendPlanToDm(8, PLAN);
    expect(w.transmitDm).toHaveBeenCalledTimes(1);
    expect(w.transmitDm).toHaveBeenCalledWith(8, linePayload('c-test-1'));
    expect(w.planHandOffsRef.current[0].form).toBe(FORM);
  });

  test('the second tap reads the thread as it stands, and hands a refused bubble to the thread\'s retry', () => {
    const c = clock();
    const w = wired();
    w.sendPlanToDm(8, PLAN);
    const refused = failedBubble('c-test-1');
    w.directMessagesRef.current = [{ userId: 5, messages: [] }, { userId: 8, messages: [refused] }];
    c.later(20000);
    w.sendPlanToDm(8, PLAN);
    expect(w.retryFailedDm).toHaveBeenCalledTimes(1);
    expect(w.retryFailedDm).toHaveBeenCalledWith(8, refused);
    expect(w.transmitDm).toHaveBeenCalledTimes(1);
    expect(w.clearPlanForm).not.toHaveBeenCalled();
  });

  test('two taps inside a second reach the send path once', () => {
    const c = clock();
    const w = wired();
    w.sendPlanToDm(8, PLAN);
    c.later(300);
    w.sendPlanToDm(8, PLAN);
    expect(w.transmitDm).toHaveBeenCalledTimes(1);
    expect(w.retryFailedDm).not.toHaveBeenCalled();
  });

  test('and a plan the thread already has clears the form and sends nothing', () => {
    const c = clock();
    const w = wired();
    w.sendPlanToDm(8, PLAN);
    w.planHandOffsRef.current[0].started = 2;
    w.directMessagesRef.current = [{ userId: 8, messages: [storedRow('c-test-1', 41), storedRow('c-test-2', 42)] }];
    c.later(20000);
    w.sendPlanToDm(8, PLAN);
    expect(w.transmitDm).toHaveBeenCalledTimes(1);
    expect(w.clearPlanForm).toHaveBeenCalledTimes(1);
  });

  test('transmitDm keeps a client id it is handed, which is what makes the rows findable', () => {
    const transmit = hookCall('  const transmitDm = useCallback(');
    expect(transmit).toMatch(/const clientId = payload\.client_id \|\| newClientId\(\);/);
    expect(transmit).toMatch(/clientId,\n\s+pending: true,/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. The rest: the next message, and the form
// ═══════════════════════════════════════════════════════════════════════════

describe('where one hand-off stands (planHandOffStep)', () => {
  test('the first message is next until it has been started', () => {
    expect(planHandOffStep([], IDS, 0)).toEqual({ state: 'send', index: 0, bubble: null });
    expect(planHandOffStep(undefined, IDS, 0)).toEqual({ state: 'send', index: 0, bubble: null });
  });

  test('started and still sending is waiting', () => {
    const b = bubble('c-test-1');
    expect(planHandOffStep([b], IDS, 1)).toEqual({ state: 'waiting', index: 0, bubble: b });
  });

  test('the card is next only once the line is stored', () => {
    expect(planHandOffStep([bubble('c-test-1')], IDS, 1).state).toBe('waiting');
    expect(planHandOffStep([storedRow('c-test-1', 41)], IDS, 1)).toEqual({ state: 'send', index: 1, bubble: null });
    expect(planHandOffStep([storedRow('c-test-1', 41), bubble('c-test-2')], IDS, 2).state).toBe('waiting');
  });

  test('stored is said by the row: its client id, a server id, not sending, not failed', () => {
    const both = [storedRow('c-test-1', 41), storedRow('c-test-2', 42)];
    expect(planHandOffStep(both, IDS, 2)).toEqual({ state: 'sent', index: 2, bubble: null });
    // A REST answer settles the bubble in place: same client id, real id.
    expect(planHandOffStep([bubble('c-test-1', { pending: false, id: 41 }), bubble('c-test-2', { pending: false, id: 42 })], IDS, 2).state).toBe('sent');
    // A bubble that stopped sending without ever getting an id is not stored.
    expect(planHandOffStep([bubble('c-test-1', { pending: false })], IDS, 1).state).toBe('waiting');
    // And an id alone does not make a row stored while it says it is still
    // sending, or that it failed.
    expect(planHandOffStep([{ ...storedRow('c-test-1', 41), pending: true }], IDS, 1).state).toBe('waiting');
    expect(planHandOffStep([{ ...storedRow('c-test-1', 41), failed: true }], IDS, 1).state).toBe('failed');
  });

  test('a bubble that has left the screen is NOT a stored message', () => {
    // Removed by the person, or the thread emptied by a block. The old rule
    // read "seen, then gone" as stored and cleared the form on it.
    expect(planHandOffStep([], IDS, 1)).toEqual({ state: 'waiting', index: 0, bubble: null });
    expect(planHandOffStep([{ id: 41, sender: 'You', text: 'x' }], IDS, 1).state).toBe('waiting');
    expect(planHandOffStep([storedRow('c-test-1', 41)], IDS, 2)).toEqual({ state: 'waiting', index: 1, bubble: null });
  });

  test('but a message already seen stored stays stored when its row is no longer on the page', () => {
    expect(planHandOffStep([], IDS, 2, 1)).toEqual({ state: 'waiting', index: 1, bubble: null });
    expect(planHandOffStep([storedRow('c-test-2', 42)], IDS, 2, 1)).toEqual({ state: 'sent', index: 2, bubble: null });
    expect(planHandOffStep([], IDS, 2, 2)).toEqual({ state: 'sent', index: 2, bubble: null });
    // The count never reaches past the plan, whatever it is handed.
    expect(planHandOffStep([], IDS, 2, 9)).toEqual({ state: 'sent', index: 2, bubble: null });
  });

  test('a refused message is failed, and names its bubble', () => {
    const b = failedBubble('c-test-1');
    expect(planHandOffStep([b], IDS, 1)).toEqual({ state: 'failed', index: 0, bubble: b });
    const card = failedBubble('c-test-2');
    expect(planHandOffStep([storedRow('c-test-1', 41), card], IDS, 2)).toEqual({ state: 'failed', index: 1, bubble: card });
  });

  test('somebody else\'s rows and other sends are not this plan', () => {
    const others = [{ id: 7, sender: 'Ana', text: 'hey' }, failedBubble('c-other'), storedRow('c-else', 9)];
    expect(planHandOffStep([...others, storedRow('c-test-1', 41), storedRow('c-test-2', 42)], IDS, 2).state).toBe('sent');
    expect(planHandOffStep(others, IDS, 1).state).toBe('waiting');
  });
});

describe('whether the form is as it was at the tap (formUntouched)', () => {
  const friends = [{ id: 8, name: 'Ria' }];
  const form = (over = {}) => ({
    flockName: 'Friday dinner', flockFriends: friends, flockDate: 'Tonight', flockTime: '8 PM',
    selectedVenueForCreate: KOME, inviteSearch: '', flockCashPool: false, flockBudgetContext: 'dinner', flockGhostMode: true,
    ...over,
  });

  test('the same values and the same lists', () => {
    expect(formUntouched(form(), form())).toBe(true);
  });

  test('any one thing changed is new work, the day and a search for a second person included', () => {
    const then = form();
    const changes = {
      flockName: 'Saturday dinner',
      flockFriends: [...friends],
      flockDate: 'Tomorrow',
      flockTime: '9 PM',
      selectedVenueForCreate: null,
      inviteSearch: 'be',
      flockCashPool: true,
      flockBudgetContext: 'drinks',
      flockGhostMode: false,
    };
    expect(Object.keys(changes).sort()).toEqual([...PLAN_FORM_FIELDS].sort());
    for (const [field, value] of Object.entries(changes)) {
      expect([field, formUntouched(then, form({ [field]: value }))]).toEqual([field, false]);
    }
    expect(formUntouched(null, form())).toBe(false);
    expect(formUntouched(form(), null)).toBe(false);
  });

  test('App.js notes every one of those fields, each render', () => {
    const line = APP.split('\n').find((l) => l.trim().startsWith('planFormRef.current = {'));
    expect(line).toBeTruthy();
    const noted = line.slice(line.indexOf('{') + 1, line.lastIndexOf('}')).split(',').map((s) => s.trim()).filter(Boolean);
    expect(noted.sort()).toEqual([...PLAN_FORM_FIELDS].sort());
  });

  test('and what clears the form is what a made flock clears, the day and hour included', () => {
    const clear = hookCall('  const clearPlanForm = useCallback(');
    const lines = CREATE_SRC.split('\n');
    const flockPath = lines.find((l) => l.includes("setFlockName(''); setFlockFriends([]);"));
    const flockTimes = lines.find((l) => l.includes("setFlockDate('Tonight'); setFlockTime('9 PM');"));
    expect(flockPath).toBeTruthy();
    expect(flockTimes).toBeTruthy();
    const calls = (src) => [...src.matchAll(/\b(set[A-Z]\w+\([^)]*\))/g)].map((m) => m[1]).sort();
    expect(calls(clear)).toEqual(calls(`${flockPath}\n${flockTimes}`));
    expect(calls(clear)).toEqual(expect.arrayContaining(["setFlockDate('Tonight')", "setFlockTime('9 PM')"]));
  });
});

describe('after the tap, each time the threads change (advancePlanHandOffs)', () => {
  const thread = (messages, userId = 8) => [{ userId: 5, messages: [] }, { userId, messages }];
  const QUIET = { sends: [], clearForm: false };
  const cardSend = (userId, clientId) => ({ userId, payload: expect.objectContaining({ text: 'Check out Kome!', message_type: 'venue_card', client_id: clientId, image_url: null, reply_to_id: null, reply_to: null }) });
  const going = () => { const h = handOffs(); h.tap(0); return h; };

  test('nothing happens while the line is on its way', () => {
    const h = going();
    expect(advancePlanHandOffs(h.list, thread([bubble('c-test-1')]), FORM)).toEqual(QUIET);
    expect(h.list[0]).toMatchObject({ started: 1, confirmed: 0, done: false });
  });

  test('the card goes when the line is stored, once', () => {
    const h = going();
    const first = advancePlanHandOffs(h.list, thread([storedRow('c-test-1', 41)]), FORM);
    expect(first).toEqual({ sends: [cardSend(8, 'c-test-2')], clearForm: false });
    expect(first.sends[0].payload.venue_data.place_id).toBe('p-kome');
    expect(h.list[0]).toMatchObject({ started: 2, confirmed: 1 });
    // The threads change again before the card's bubble is drawn: not twice.
    expect(advancePlanHandOffs(h.list, thread([storedRow('c-test-1', 41)]), FORM)).toEqual(QUIET);
  });

  test('the form is cleared once the whole plan is stored, and the plan is done with', () => {
    const h = going();
    h.list[0].started = 2;
    expect(advancePlanHandOffs(h.list, thread([storedRow('c-test-1', 41), storedRow('c-test-2', 42)]), FORM)).toEqual({ sends: [], clearForm: true });
    expect(h.list).toEqual([]);
  });

  test('a form changed in any way since the tap is kept, and that is decided once', () => {
    for (const change of [{ flockDate: 'Tomorrow' }, { inviteSearch: 'be' }, { flockFriends: [{ id: 8 }, { id: 9 }] }]) {
      const h = going();
      h.list[0].started = 2;
      const stored = thread([storedRow('c-test-1', 41), storedRow('c-test-2', 42)]);
      expect(advancePlanHandOffs(h.list, stored, { ...FORM, ...change })).toEqual(QUIET);
      expect(h.list).toHaveLength(1);
      expect(h.list[0].done).toBe(true);
      // The search is deleted again, so the form compares equal once more.
      // Some other thread changing must not clear it now.
      expect(advancePlanHandOffs(h.list, stored, FORM)).toEqual(QUIET);
      expect(h.list).toHaveLength(1);
    }
  });

  test('a form the person is back on is kept, changed or not', () => {
    const h = going();
    h.list[0].started = 2;
    planFormReopened(h.list);
    expect(advancePlanHandOffs(h.list, thread([storedRow('c-test-1', 41), storedRow('c-test-2', 42)]), FORM)).toEqual(QUIET);
    expect(h.list[0]).toMatchObject({ done: true, returned: true });
  });

  test('a refused plan keeps the form, and stays watched so a Retry that lands finishes it', () => {
    const h = going();
    expect(advancePlanHandOffs(h.list, thread([failedBubble('c-test-1')]), FORM)).toEqual(QUIET);
    expect(h.list).toHaveLength(1);
    // The friend request is accepted, Retry is tapped, the line is stored.
    expect(advancePlanHandOffs(h.list, thread([storedRow('c-test-1', 41)]), FORM)).toEqual({ sends: [cardSend(8, 'c-test-2')], clearForm: false });
    expect(advancePlanHandOffs(h.list, thread([storedRow('c-test-1', 41), storedRow('c-test-2', 42)]), FORM)).toEqual({ sends: [], clearForm: true });
    expect(h.list).toEqual([]);
  });

  test('a thread emptied under the plan is not a stored plan', () => {
    const h = going();
    h.list[0].started = 2;
    expect(advancePlanHandOffs(h.list, thread([]), FORM)).toEqual(QUIET);
    expect(h.list).toHaveLength(1);
  });

  test('a thread that is not in the list right now leaves the plan as it is', () => {
    const h = going();
    expect(advancePlanHandOffs(h.list, [{ userId: 5, messages: [] }], FORM)).toEqual(QUIET);
    expect(advancePlanHandOffs(h.list, null, FORM)).toEqual(QUIET);
    expect(h.list).toHaveLength(1);
    expect(h.list[0]).toMatchObject({ started: 1, done: false });
  });

  test('a second plan sent before the first one\'s card does not take that card with it', () => {
    // Ana's line is on its way when a plan for Ben is sent from the same form.
    const h = handOffs();
    h.tap(0);
    h.tap(3, { userId: 9, plan: OTHER, form: { ...FORM, flockName: 'Saturday lunch' } });
    const benForm = h.list[1].form;
    const threads = (ana, ben) => [{ userId: 8, messages: ana }, { userId: 9, messages: ben }];
    // Ana's line is stored: her card goes, though the form is Ben's plan now.
    expect(advancePlanHandOffs(h.list, threads([storedRow('c-test-1', 41)], [bubble('c-test-3')]), benForm))
      .toEqual({ sends: [cardSend(8, 'c-test-2')], clearForm: false });
    // Ana's plan is all stored. It is not the form's plan, so nothing clears.
    expect(advancePlanHandOffs(h.list, threads([storedRow('c-test-1', 41), storedRow('c-test-2', 42)], [bubble('c-test-3')]), benForm)).toEqual(QUIET);
    expect(h.list.map((x) => x.userId)).toEqual([9]);
    // Ben's line, then his card, then the form.
    expect(advancePlanHandOffs(h.list, threads([], [storedRow('c-test-3', 43)]), benForm)).toEqual({ sends: [cardSend(9, 'c-test-4')], clearForm: false });
    expect(advancePlanHandOffs(h.list, threads([], [storedRow('c-test-3', 43), storedRow('c-test-4', 44)]), benForm)).toEqual({ sends: [], clearForm: true });
    expect(h.list).toEqual([]);
  });

  test('both plans can move in one pass', () => {
    const h = handOffs();
    h.tap(0);
    h.tap(3, { userId: 9, plan: OTHER });
    const out = advancePlanHandOffs(h.list, [{ userId: 8, messages: [storedRow('c-test-1', 41)] }, { userId: 9, messages: [storedRow('c-test-3', 43)] }], FORM);
    expect(out.sends).toEqual([cardSend(8, 'c-test-2'), cardSend(9, 'c-test-4')]);
  });

  test('a line that has scrolled off the newest page does not hold the plan open', () => {
    const h = going();
    advancePlanHandOffs(h.list, thread([storedRow('c-test-1', 41)]), FORM);
    // Fifty newer messages later the page no longer has the line; the card's
    // Retry has just landed.
    expect(advancePlanHandOffs(h.list, thread([storedRow('c-test-2', 99)]), FORM)).toEqual({ sends: [], clearForm: true });
    expect(h.list).toEqual([]);
  });

  test('with nothing handed off, nothing happens', () => {
    expect(advancePlanHandOffs([], thread([]), FORM)).toEqual(QUIET);
  });

  test('"back on the form" marks the form\'s own plan and no other', () => {
    const h = handOffs();
    planFormReopened(h.list);
    h.tap(0);
    h.tap(3, { userId: 9, plan: OTHER });
    planFormReopened(h.list);
    expect(h.list.map((x) => x.returned)).toEqual([false, true]);
  });

  test('only the plan that lost a message is forgotten; another one still going is left', () => {
    const h = handOffs();
    h.tap(0);
    h.tap(3, { plan: OTHER });
    const first = [storedRow('c-test-1', 41), storedRow('c-test-3', 51)];
    expect(advancePlanHandOffs(h.list, [{ userId: 8, messages: first }], FORM).sends).toHaveLength(2);
    expect(h.list.map((x) => x.rows)).toEqual([[41, null], [51, null]]);
    advancePlanHandOffs(h.list, [{ userId: 8, messages: first }], FORM, [{ kind: 'dm', messageId: 51 }]);
    expect(h.list.map((x) => x.ids[0])).toEqual(['c-test-1']);
  });

  test('nothing taken back, or no record at all, forgets nothing', () => {
    const h = handOffs();
    h.tap(0);
    h.list[0].rows = [41, null];
    forgetRetractedPlans(h.list, null);
    forgetRetractedPlans(h.list, []);
    forgetRetractedPlans(h.list, [null, { kind: 'dm' }, { kind: 'dm', messageId: null }]);
    expect(h.list).toHaveLength(1);
    // A message not stored yet has no row, and "no row" matches nothing.
    forgetRetractedPlans(h.list, [{ kind: 'dm', messageId: 'null' }]);
    expect(h.list).toHaveLength(1);
    forgetRetractedPlans(h.list, [{ kind: 'dm', messageId: 41 }]);
    expect(h.list).toEqual([]);
  });
});

describe('the rest, wired (App.js)', () => {
  const ADVANCE = '  useEffect(() => {\n    const next = advancePlanHandOffs(';
  const REOPENED = "  useEffect(() => {\n    if (currentScreen === 'create') planFormReopened(";

  test('each change of the threads sends what is next and clears the form when told to', () => {
    const h = handOffs();
    h.tap(0);
    const transmitDm = jest.fn();
    const clearPlanForm = jest.fn();
    const pass = (directMessages, log = []) => run(hookCall(ADVANCE), {
      useEffect: (fn) => fn(),
      advancePlanHandOffs,
      planHandOffsRef: { current: h.list },
      planFormRef: { current: FORM },
      retractionsRef: { current: { seq: log.length, log } },
      directMessages,
      transmitDm,
      clearPlanForm,
    });
    pass([{ userId: 8, messages: [storedRow('c-test-1', 41)] }]);
    expect(transmitDm).toHaveBeenCalledTimes(1);
    expect(transmitDm.mock.calls[0][0]).toBe(8);
    expect(transmitDm.mock.calls[0][1]).toMatchObject({ message_type: 'venue_card', client_id: 'c-test-2' });
    expect(clearPlanForm).not.toHaveBeenCalled();
    pass([{ userId: 8, messages: [storedRow('c-test-1', 41), storedRow('c-test-2', 42)] }]);
    expect(transmitDm).toHaveBeenCalledTimes(1);
    expect(clearPlanForm).toHaveBeenCalledTimes(1);
  });

  test('the same pass reads the record of messages taken back, on the change that removes the row', () => {
    const h = handOffs();
    h.tap(0);
    const transmitDm = jest.fn();
    const clearPlanForm = jest.fn();
    const pass = (directMessages, log) => run(hookCall(ADVANCE), {
      useEffect: (fn) => fn(),
      advancePlanHandOffs,
      planHandOffsRef: { current: h.list },
      planFormRef: { current: FORM },
      retractionsRef: { current: { seq: log.length, log } },
      directMessages,
      transmitDm,
      clearPlanForm,
    });
    pass([{ userId: 8, messages: [storedRow('c-test-1', 41)] }], []);
    expect(transmitDm).toHaveBeenCalledTimes(1);
    // The line is unsent while the card is on its way.
    pass([{ userId: 8, messages: [bubble('c-test-2')] }], [{ kind: 'dm', messageId: 41, seq: 1 }]);
    expect(h.list).toEqual([]);
    // The card landing afterwards finishes nothing and clears nothing.
    pass([{ userId: 8, messages: [storedRow('c-test-2', 42)] }], [{ kind: 'dm', messageId: 41, seq: 1 }]);
    expect(transmitDm).toHaveBeenCalledTimes(1);
    expect(clearPlanForm).not.toHaveBeenCalled();
  });

  test('each of the three places App.js takes a direct message out of a thread writes to that record first', () => {
    // What the fix leans on, and it predates the fix: an unsend heard from
    // the server (another device, or the other person), an unsend made here,
    // and a takedown heard live. Each one's write comes before its own
    // removal and after the removal before it, so none borrows another's.
    //
    // What this does not cover is the lib's third limit: a row a history
    // read simply no longer returns is written nowhere.
    const places = (needle) => {
      const at = [];
      for (let i = APP.indexOf(needle); i !== -1; i = APP.indexOf(needle, i + 1)) at.push(i);
      return at;
    };
    const logs = places("noteRetraction(retractionsRef, { kind: 'dm', messageId");
    const removals = places('applyTakedownToDms(prev');
    expect(logs).toHaveLength(3);
    // The fourth removal is a report, which hides somebody else's message on
    // the reporter's own screen: nothing of the sender's goes that way.
    expect(removals).toHaveLength(4);
    logs.forEach((at, i) => {
      expect(at).toBeLessThan(removals[i]);
      if (i > 0) expect(at).toBeGreaterThan(removals[i - 1]);
    });
    expect(APP.slice(removals[3] - 400, removals[3])).toMatch(/onReported=\{\(ev\) => \{/);
  });

  test('it runs on the threads and on nothing that can go stale: no block list is asked', () => {
    const effect = hookCall(ADVANCE);
    expect(effect).toMatch(/\}, \[directMessages, transmitDm, clearPlanForm\]\);$/);
    expect(effect).not.toMatch(/dmBlocked/);
  });

  test('showing the create screen marks the form as the person\'s, and it is read before the threads are', () => {
    const h = handOffs();
    h.tap(0);
    const show = (currentScreen) => run(hookCall(REOPENED), {
      useEffect: (fn) => fn(), planFormReopened, planHandOffsRef: { current: h.list }, currentScreen,
    });
    show('dmDetail');
    expect(h.list[0].returned).toBe(false);
    show('create');
    expect(h.list[0].returned).toBe(true);
    expect(hookCall(REOPENED)).toMatch(/\}, \[currentScreen\]\);$/);
    expect(APP.indexOf(REOPENED)).toBeGreaterThan(-1);
    expect(APP.indexOf(REOPENED)).toBeLessThan(APP.indexOf(ADVANCE));
    // And the screen it names is the one the form is drawn on.
    expect(APP).toMatch(/if \(currentScreen === 'create'\) \{/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 5. The row an echo settles says which send it was
// ═══════════════════════════════════════════════════════════════════════════

describe('a stored DM row carries its send\'s client id, however it got here', () => {
  test('from the live echo', () => {
    const listener = hookCall('    const unsub = onNewDm(');
    const mapped = listener.slice(listener.indexOf('const mapped = withoutBlockedQuote({'), listener.indexOf('const previewText'));
    expect(mapped).toMatch(/\.\.\.\(msg\.client_id \? \{ clientId: msg\.client_id \} : \{\}\),/);
  });

  test('from a history read', () => {
    expect(moduleConst('mapDmRow')).toMatch(/\.\.\.\(m\.client_id \? \{ clientId: m\.client_id \} : \{\}\),/);
  });

  test('and from the REST answer, which settles the bubble in place and keeps what it had', () => {
    const transmit = hookCall('  const transmitDm = useCallback(');
    expect(transmit).toMatch(/d\.messages\.map\(m => \(m\.id === tempId \? \{ \.\.\.m, \.\.\.patch \} : m\)\)/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 6. A new thread's first read does not take its first message away
// ═══════════════════════════════════════════════════════════════════════════

const HELPERS = [
  'SERVER_ID_MAX', 'isServerId', 'sameSend', 'newClientId', 'echoMatches', 'newestServerId',
  'sendLandedAs', 'landedSends', 'orderByServerId', 'retractedSince', 'retractedIdsIn',
  'saidByAny', 'withoutBlockedQuote', 'dropRetracted', 'DM_PAGE_SIZE', 'heldServerIds',
  'pageAgainstHeld', 'heldBeforeDrop', 'mergeHistory',
];
const H = run(`${HELPERS.map(moduleConst).join('\n')}\nreturn { ${HELPERS.join(', ')} };`, { localeTime, localeDate, localeDateTime });

describe('an empty history page (mergeHistory)', () => {
  const settled = (id, clientId) => ({ id, sender: 'You', senderId: 4, text: 'Friday dinner', message_type: 'text', ...(clientId ? { clientId } : {}) });

  test('keeps a row that arrived after the read went out: the plan just stored in a new thread', () => {
    // The thread was opened empty, so the read went out holding nothing. The
    // plan was stored and echoed. Then the read's answer, built before the
    // insert, arrived with no rows.
    const held = H.heldServerIds([]);
    const onScreen = [settled(41, 'c-test-1')];
    expect(H.mergeHistory(onScreen, [], { held, reach: held })).toEqual(onScreen);
    // With the card still on its way beside it.
    const card = bubble('c-test-2', { senderId: 4, message_type: 'venue_card', afterId: 41 });
    expect(H.mergeHistory([...onScreen, card], [], { held, reach: held }).map((m) => m.id)).toEqual([41, card.id]);
  });

  test('still drops a row that was on screen when the read went out', () => {
    // The server had it before the read and no longer returns it: unsent or
    // taken down while this phone was not listening.
    const onScreen = [settled(41)];
    const held = H.heldServerIds(onScreen);
    expect(H.mergeHistory(onScreen, [], { held, reach: held })).toEqual([]);
  });

  test('keeps what came after the read, on top of what was held, and nothing else', () => {
    const before = [settled(51), settled(52), settled(53)];
    const held = H.heldServerIds(before);
    // A message arrived live while the read was away.
    expect(H.mergeHistory([...before, settled(54)], [], { held, reach: held }).map((m) => m.id)).toEqual([54]);
    // "Load earlier" answered while the read was away, and put an older page
    // above them. Those rows are not held either, but the empty answer covers
    // them: everything that was there is gone.
    expect(H.mergeHistory([settled(1), settled(2), ...before], [], { held, reach: held })).toEqual([]);
    expect(H.mergeHistory([settled(1), ...before, settled(54)], [], { held, reach: held }).map((m) => m.id)).toEqual([54]);
  });

  test('and a caller that cannot say what it held keeps the old answer', () => {
    expect(H.mergeHistory([settled(41)], [])).toEqual([]);
    expect(H.mergeHistory([settled(41), failedBubble('c-x')], []).map((m) => m.id)).toEqual(['temp-c-x']);
  });
});
