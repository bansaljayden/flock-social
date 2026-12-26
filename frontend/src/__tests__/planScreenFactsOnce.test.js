/** The head count rode on the header line and on the Going row as well. */

const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, screen, fireEvent, act } = require('@testing-library/react');

jest.mock('../components/ui/MapsChooser', () => ({
  __esModule: true,
  default: () => null,
  openMapsChooser: jest.fn(() => true),
  closeMapsChooser: jest.fn(),
}));
jest.mock('../services/api', () => ({
  __esModule: true,
  submitVenueFeedback: jest.fn(),
  getTableSummaries: jest.fn(() => Promise.resolve({})),
  getTableSummary: jest.fn(() => Promise.resolve(null)),
  isLoggedIn: jest.fn(() => false),
}));

const { localeDateTime } = require('../lib/localeFormat');
const FlockDetail = require('../screens/FlockDetail').default;

const SRC = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(SRC, ...p), 'utf8');
const DETAIL_SRC = read('screens', 'FlockDetail.js');
const APP = read('App.js').replace(/\r\n/g, '\n');

const PARAMS = (() => {
  const from = DETAIL_SRC.indexOf('export default function FlockDetail({');
  const to = DETAIL_SRC.indexOf('}) {', from);
  return DETAIL_SRC.slice(from, to).split('\n').slice(1).map((l) => l.replace(/\/\/.*$/, '').trim())
    .filter(Boolean).flatMap((l) => l.split(',')).map((w) => w.trim()).filter(Boolean);
})();

// Tuesday 3 November 2026, noon local, and the plan two days on at 8 PM.
const NOW = new Date(2026, 10, 3, 12, 0, 0);
const AT = new Date(2026, 10, 5, 20, 0, 0);
const WHEN = localeDateTime(AT, [], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

const HOST = { id: 9, name: 'Ava Stone', status: 'accepted' };
const plan = (extra = {}) => ({
  id: 41,
  name: 'Friday Crew',
  host: 'Ava Stone',
  creatorId: 9,
  status: 'planning',
  venue: 'Copper Finch',
  venueId: 'ChIJcopperFinch01',
  venueAddress: '125 E 3rd St',
  venueLat: 40.61,
  venueLng: -75.37,
  eventTime: AT.toISOString(),
  time: 'Thu 8:00 PM',
  members: [
    HOST,
    { id: 11, name: 'Jo Park', status: 'accepted' },
    { id: 12, name: 'Sam Lee', status: 'accepted' },
    { id: 13, name: 'Priya Shah', status: 'invited' },
    { id: 14, name: 'Leo Martin', status: 'declined' },
  ],
  guests: [],
  votes: [
    { venue: 'Copper Finch', place_id: 'ChIJcopperFinch01', voters: ['Jo Park', 'Sam Lee'] },
  ],
  // What the server sends for this plan: every signal met, so the retired
  // meter would have read "Ready" beside the "Planning" badge.
  momentum: { score: 80, stage: 'locked_in', accepted: 3, totalMembers: 5, responded: 4, hasVenue: true, hasTime: true, uniqueVoters: 2 },
  ...extra,
});

const props = (flock, over = {}) => {
  const p = {};
  for (const name of PARAMS) p[name] = jest.fn();
  return Object.assign(p, {
    DialogBehavior: () => null,
    MissingFlockPanel: () => null,
    authUser: { id: 9 },
    checkinSaving: false,
    colors: {},
    confirmingPlan: false,
    crowdPredictions: {},
    feedbackState: { crowdLevel: null, priceWorth: null, rating: null },
    feedbackSubmitting: false,
    getSelectedFlock: () => flock,
    recapSharing: false,
    rerunningFlockId: null,
    // App.js resolves a chip to an instant; every chip lands on the plan's
    // own day here, which is all the editor's opening needs.
    resolveEventTime: () => new Date(AT),
    rosterError: null,
    savingEventTime: false,
    showTimeEditor: false,
    slideFillRef: { current: null },
    slidePctRef: { current: 0 },
    slideRef: { current: null },
    slideStage: 'idle',
    slideThumbRef: { current: null },
    slidingRef: { current: false },
    styles: { card: {} },
    submittedFeedback: new Set(),
    timeEditDay: 'Tonight',
    timeEditHour: '9 PM',
    voteTotal: (v) => (v.voters || []).length,
  }, over);
};

const occurrences = (text, needle) => text.split(needle).length - 1;

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
});
afterEach(() => {
  jest.useRealTimers();
});

describe('the host, on a plan still being made', () => {
  test('the parameter list was read, and the meter\'s two props are not in it', () => {
    expect(PARAMS).toContain('colors');
    expect(PARAMS).not.toContain('MOMENTUM_STAGES');
    expect(PARAMS).not.toContain('momentumStageKey');
  });

  test('each fact is on screen once', () => {
    const { container } = render(React.createElement(FlockDetail, props(plan())));
    const text = container.textContent;
    // The host: the header line, and no Created by row.
    expect(occurrences(text, 'Ava Stone')).toBe(1);
    expect(screen.getByText('Hosted by Ava Stone')).toBeInTheDocument();
    expect(text).not.toContain('Created by');
    // The time, in full, once. Not the short form the list carries either.
    expect(occurrences(text, WHEN)).toBe(1);
    expect(text).not.toContain('Thu 8:00 PM');
    // The status: the badge's word, once, and nothing beside it saying more.
    expect(occurrences(text, 'Planning')).toBe(1);
    for (const gone of ['Still Planning', 'Ready', 'Momentum', 'RSVPs', 'Venue set', 'Time set', 'voted']) {
      expect(text).not.toContain(gone);
    }
    // The head count: the Going row, out of the five asked, and not the header.
    expect(screen.getByRole('heading', { name: 'Going (3 of 5)' })).toBeInTheDocument();
    expect(text).not.toMatch(/\d+ going/);
    // The venue: its card.
    expect(screen.getByRole('heading', { name: 'Copper Finch' })).toBeInTheDocument();
  });

  test('the time pill is the host\'s way into the editor, on the plan\'s own hour', () => {
    const p = props(plan());
    render(React.createElement(FlockDetail, p));
    const pill = screen.getByRole('button', { name: `Change the time, ${WHEN}` });
    expect(pill.className).toContain('hit44');
    fireEvent.click(pill);
    expect(p.setTimeEditHour).toHaveBeenCalledWith('8 PM');
    expect(p.setTimeEditDay).toHaveBeenCalledTimes(1);
    expect(p.setShowTimeEditor).toHaveBeenCalledWith(41);
  });

  test('the editor is drawn for the plan it was opened on, and a late save leaves another plan\'s up', async () => {
    let answer;
    const saveFlockEventTime = jest.fn(() => new Promise((resolve) => { answer = resolve; }));
    const p = props(plan({ eventTime: new Date(2026, 10, 5, 19, 0, 0).toISOString() }), { showTimeEditor: 41, saveFlockEventTime });
    const { rerender } = render(React.createElement(FlockDetail, p));
    fireEvent.click(screen.getByRole('button', { name: 'Save time' }));
    expect(saveFlockEventTime.mock.calls[0][0]).toBe(41);
    rerender(React.createElement(FlockDetail, props(plan({ id: 52 }), { showTimeEditor: 41 })));
    expect(screen.queryByRole('button', { name: 'Save time' })).toBeNull();
    await act(async () => { answer(); });
    const [close] = p.setShowTimeEditor.mock.calls.pop();
    expect([close(41), close(52)]).toEqual([false, 52]);
  });

  test('saving the time the plan already has closes the editor and sends nothing', () => {
    const p = props(plan(), { showTimeEditor: 41 });
    render(React.createElement(FlockDetail, p));
    fireEvent.click(screen.getByRole('button', { name: 'Save time' }));
    expect(p.saveFlockEventTime).not.toHaveBeenCalled();
    expect(p.setShowTimeEditor).toHaveBeenCalledWith(false);
    expect(p.showToast).not.toHaveBeenCalled();
  });

  test('App.js puts the editor away when the plan\'s screen goes', () => {
    const at = APP.indexOf('  const planScreenOf = ');
    const lines = APP.slice(at, APP.indexOf('[planScreenOf]);', at) + '[planScreenOf]);'.length);
    const run = new Function('React', 'currentScreen', 'selectedFlockId', 'setShowTimeEditor', lines);
    const set = jest.fn();
    const Shell = ({ on, plan: id }) => { run(React, on, id, set); return null; };
    const { rerender } = render(React.createElement(Shell, { on: 'detail', plan: 41 }));
    rerender(React.createElement(Shell, { on: 'detail', plan: 41 }));
    expect(set).not.toHaveBeenCalled();
    rerender(React.createElement(Shell, { on: 'detail', plan: 52 }));
    expect(set.mock.calls).toEqual([[false]]);
    rerender(React.createElement(Shell, { on: 'chatDetail', plan: 52 }));
    expect(set).toHaveBeenCalledTimes(2);
  });

  test('a plan with no time yet offers to set one', () => {
    const p = props(plan({ eventTime: null, time: 'TBD' }));
    render(React.createElement(FlockDetail, p));
    fireEvent.click(screen.getByRole('button', { name: 'Set a time' }));
    expect(p.setTimeEditHour).toHaveBeenCalledWith('9 PM');
    expect(p.setTimeEditDay).toHaveBeenCalledWith('Tonight');
    expect(p.setShowTimeEditor).toHaveBeenCalledWith(41);
  });

  test('every control the screen had is still there', () => {
    const p = props(plan());
    render(React.createElement(FlockDetail, p));
    for (const name of ['Back to your plans', 'Details', 'Directions', 'Invite', 'Open chat']) {
      expect(screen.getByRole('button', { name: new RegExp(`^${name}`) })).toBeInTheDocument();
    }
    expect(screen.getByRole('button', { name: /^Change the venue/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Copper Finch/, pressed: false })).toBeInTheDocument();
    // Lock it in. Its explainer sentence went with the fine print.
    expect(screen.queryByText(/Locking it in tells everyone/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Lock it in' }));
    expect(p.confirmFlockPlan).toHaveBeenCalledWith(41);
    // One Open Chat, and it opens the chat.
    expect(screen.getAllByRole('button', { name: /Open chat/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Open chat' }));
    expect(p.setCurrentScreen).toHaveBeenCalledWith('chatDetail');
  });

  test('with no venue the lock-in step says what it needs and offers no button', () => {
    render(React.createElement(FlockDetail, props(plan({ venue: 'TBD', venueId: null }))));
    expect(screen.getByText('Pick a venue and you can lock the plan in.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Lock it in' })).toBeNull();
  });
});

describe('everyone else', () => {
  const member = { authUser: { id: 11 } };

  test('reads the time once, and has no editor and no lock-in step', () => {
    const { container } = render(React.createElement(FlockDetail, props(plan(), member)));
    expect(occurrences(container.textContent, WHEN)).toBe(1);
    expect(screen.queryByRole('button', { name: /Change the time/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Lock it in' })).toBeNull();
    expect(container.textContent).not.toContain('Locking it in');
    expect(screen.getByRole('button', { name: /^Vote on venues/ })).toBeInTheDocument();
  });

  test('once the place is locked in, the venue row shows the votes and no longer asks for one', () => {
    render(React.createElement(FlockDetail, props(plan({ status: 'confirmed' }), member)));
    expect(screen.getByRole('button', { name: /^Venue votes/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Vote on venues/ })).toBeNull();
  });

  test('a place locked in lists the votes as a tally, with nothing to tap', () => {
    const votes = [{ venue: 'Copper Finch', type: 'Bar', voters: ['You'] }, { venue: 'Corvid', type: 'Bar', voters: ['Sam Lee'] }];
    const tappable = () => [...screen.queryAllByRole('button', { pressed: true }), ...screen.queryAllByRole('button', { pressed: false })];
    const view = render(React.createElement(FlockDetail, props(plan({ votes }), member)));
    expect(tappable()).toHaveLength(2);
    view.unmount();
    for (const status of ['confirmed', 'locked']) {
      const { unmount } = render(React.createElement(FlockDetail, props(plan({ status, votes }), member)));
      expect(screen.getByText('Corvid')).toBeInTheDocument();
      expect(tappable()).toHaveLength(0);
      unmount();
    }
  });

  test('a plan with no time says so, in the words the chat header uses', () => {
    render(React.createElement(FlockDetail, props(plan({ eventTime: null, time: 'TBD' }), member)));
    expect(screen.getByText('Time still open')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Set a time' })).toBeNull();
  });

  test('when everyone asked is going, the count is just the count', () => {
    const flock = plan({ members: [HOST, { id: 11, name: 'Jo Park', status: 'accepted' }] });
    render(React.createElement(FlockDetail, props(flock, member)));
    expect(screen.getByRole('heading', { name: 'Going (2)' })).toBeInTheDocument();
  });

  test('a guest who answered the link is asked and going like anyone', () => {
    const flock = plan({ guests: [{ id: 'g-1', guestId: 1, name: 'Casey', status: 'accepted', isGuest: true }, { id: 'g-2', guestId: 2, name: 'Riley', status: 'out', isGuest: true }] });
    render(React.createElement(FlockDetail, props(flock, member)));
    expect(screen.getByRole('heading', { name: 'Going (4 of 7)' })).toBeInTheDocument();
  });

  test('the count is the same whichever App.js loader filled the roster', () => {
    const full = plan();
    const askedIds = full.members.map((m) => String(m.id));
    const acceptedOnly = full.members.filter((m) => m.status === 'accepted');
    const { unmount } = render(React.createElement(FlockDetail, props(plan({ askedIds }), member)));
    expect(screen.getByRole('heading', { name: 'Going (3 of 5)' })).toBeInTheDocument();
    unmount();
    const r = render(React.createElement(FlockDetail, props(plan({ members: acceptedOnly, askedIds }), member)));
    expect(screen.getByRole('heading', { name: 'Going (3 of 5)' })).toBeInTheDocument();
    r.unmount();
    const out = [{ id: 'g-2', guestId: 2, name: 'Riley', status: 'declined', isGuest: true }];
    render(React.createElement(FlockDetail, props(plan({ members: acceptedOnly, askedIds, guests: out }), member)));
    expect(screen.getByRole('heading', { name: 'Going (3 of 6)' })).toBeInTheDocument();
  });

  test('a member who said no was asked, so the host reads one of two', () => {
    render(React.createElement(FlockDetail, props(plan({ members: [HOST, { id: 11, name: 'Bea Cole', status: 'declined' }] }))));
    expect(screen.getByRole('heading', { name: 'Going (1 of 2)' })).toBeInTheDocument();
  });
});

describe('a plan that has ended', () => {
  test('a cancelled plan says Cancelled once, never Done, and its time cannot move', () => {
    const { container } = render(React.createElement(FlockDetail, props(plan({ status: 'cancelled' }))));
    const text = container.textContent;
    expect(occurrences(text, 'Cancelled')).toBe(1);
    expect(text).not.toContain('Done');
    expect(occurrences(text, WHEN)).toBe(1);
    expect(screen.queryByRole('button', { name: /Change the time/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Lock it in' })).toBeNull();
  });

  test('an ended plan that never had a time draws no time at all', () => {
    const { container } = render(React.createElement(FlockDetail, props(plan({ status: 'cancelled', eventTime: null, time: 'TBD' }))));
    expect(container.textContent).not.toContain('Time still open');
    expect(screen.queryByRole('button', { name: 'Set a time' })).toBeNull();
  });
});

describe('the header keeps its focus ring visible on navy', () => {
  test('both header controls draw the near-white ring', () => {
    const { container } = render(React.createElement(FlockDetail, props(plan())));
    expect(screen.getByRole('button', { name: 'Back to your plans' }).classList.contains('plan-head-control')).toBe(true);
    expect(screen.getByRole('button', { name: `Change the time, ${WHEN}` }).classList.contains('plan-head-control')).toBe(true);
    expect(container.querySelectorAll('.plan-head-control')).toHaveLength(2);
    // jsdom has no :focus-visible, so the rule itself is pinned.
    expect(read('index.css')).toMatch(/\.plan-head-control:focus-visible\s*\{\s*outline-color:\s*rgba\(255,255,255,0\.9\);\s*\}/);
  });
});

describe('the vote list after the host moved the plan to another place', () => {
  const moved = (votes) => plan({ venue: 'Lantern Room', venueId: 'ChIJlanternRoom02', votes });
  const voteRows = (container) => [...container.querySelectorAll('button[aria-pressed]')]
    .filter((b) => /Copper Finch|Lantern Room/.test(b.textContent));

  test('lists the plan\'s own place beside the one that was voted for', () => {
    const { container } = render(React.createElement(FlockDetail, props(moved([
      { venue: 'Copper Finch', place_id: 'ChIJcopperFinch01', voters: ['Jo Park'], guestCount: 1 },
    ]))));
    const rows = voteRows(container);
    expect(rows.map((b) => b.textContent.replace(/\s+/g, ' ').trim())).toEqual([
      expect.stringMatching(/^Copper Finch.*Jo Park.*1 guest.*1$/),
      expect.stringMatching(/^Lantern Room.*0$/),
    ]);
  });

  test('a tap on it moves my vote there, with the plan\'s place id', () => {
    const p = props(moved([
      { venue: 'Copper Finch', place_id: 'ChIJcopperFinch01', voters: ['You', 'Jo Park'] },
    ]), { selectedFlockId: 41 });
    const { container } = render(React.createElement(FlockDetail, p));
    fireEvent.click(voteRows(container).find((b) => /Lantern Room/.test(b.textContent)));
    expect(p.updateFlockVotes).toHaveBeenCalledWith(41, [
      { venue: 'Copper Finch', place_id: 'ChIJcopperFinch01', voters: ['Jo Park'] },
      { venue: 'Lantern Room', type: 'Venue', place_id: 'ChIJlanternRoom02', voters: ['You'] },
    ]);
  });

  test('its row reads like the others, with no word under the name', () => {
    const { container } = render(React.createElement(FlockDetail, props(moved([
      { venue: 'Copper Finch', place_id: 'ChIJcopperFinch01', voters: ['Jo Park'] },
    ]))));
    const row = voteRows(container).find((b) => /Lantern Room/.test(b.textContent));
    expect(row.textContent.replace(/\s+/g, ' ').trim()).toBe('Lantern Room0');
    expect(container.textContent).not.toMatch(/Assigned/);
  });

  test('a row only the plan\'s link has voted on takes the plan\'s place id with my vote', () => {
    const p = props(moved([
      { venue: 'Copper Finch', place_id: 'ChIJcopperFinch01', voters: ['You', 'Jo Park'] },
      { venue: 'Lantern Room', place_id: null, voters: [], guestCount: 1 },
    ]), { selectedFlockId: 41 });
    const { container } = render(React.createElement(FlockDetail, p));
    expect(voteRows(container)).toHaveLength(2);
    fireEvent.click(voteRows(container).find((b) => /Lantern Room/.test(b.textContent)));
    expect(p.updateFlockVotes).toHaveBeenCalledWith(41, [
      { venue: 'Copper Finch', place_id: 'ChIJcopperFinch01', voters: ['Jo Park'] },
      { venue: 'Lantern Room', place_id: 'ChIJlanternRoom02', voters: ['You'], guestCount: 1 },
    ]);
  });

  test('a vote row under another spelling of the plan\'s place is not listed twice', () => {
    for (const row of [
      // No place id on the row, so the names decide.
      { venue: 'lantern  room', place_id: null, voters: ['Jo Park'] },
      // The plan's place id, under the name another source gave it.
      { venue: 'The Lantern Room', place_id: 'ChIJlanternRoom02', voters: ['Jo Park'] },
    ]) {
      const { container, unmount } = render(React.createElement(FlockDetail, props(moved([row]))));
      const listed = [...container.querySelectorAll('button[aria-pressed]')].filter((b) => /lantern\s+room/i.test(b.textContent));
      expect(listed.map((b) => b.textContent)).toEqual([expect.stringContaining(row.venue)]);
      unmount();
    }
  });

  test('a plan nobody has voted on still shows no list', () => {
    const { container } = render(React.createElement(FlockDetail, props(moved([]))));
    expect(voteRows(container)).toHaveLength(0);
    expect(container.textContent).not.toMatch(/Venue votes/);
  });
});
