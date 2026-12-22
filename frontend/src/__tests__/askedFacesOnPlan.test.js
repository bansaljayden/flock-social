/** "Going (1 of 3)" counted two people the screen never named. */

const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, screen } = require('@testing-library/react');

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

const FlockDetail = require('../screens/FlockDetail').default;
const { notGoingPeople } = require('../lib/planAsked');

const SRC = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(SRC, ...p), 'utf8').replace(/\r\n/g, '\n');
const DETAIL_SRC = read('screens', 'FlockDetail.js');
const APP = read('App.js');
const region = (text, from, to) => {
  const i = text.indexOf(from);
  expect(i).toBeGreaterThan(-1);
  const j = text.indexOf(to, i);
  expect(j).toBeGreaterThan(i);
  return text.slice(i, j + to.length);
};

const PARAMS = (() => {
  const from = DETAIL_SRC.indexOf('export default function FlockDetail({');
  const to = DETAIL_SRC.indexOf('}) {', from);
  return DETAIL_SRC.slice(from, to).split('\n').slice(1).map((l) => l.replace(/\/\/.*$/, '').trim())
    .filter(Boolean).flatMap((l) => l.split(',')).map((w) => w.trim()).filter(Boolean);
})();

const NOW = new Date(2026, 10, 3, 12, 0, 0);
const AT = new Date(2026, 10, 5, 20, 0, 0);
const HOST = { id: 9, name: 'Casey Hart', status: 'accepted' };

const plan = (extra = {}) => ({
  id: 52,
  name: 'Bowling',
  host: 'Casey Hart',
  creatorId: 9,
  status: 'planning',
  venue: 'Strike & Spare Lanes',
  venueId: 'ChIJstrikeSpare01',
  venueAddress: '301 Alley Rd',
  venueLat: 40.6,
  venueLng: -75.4,
  eventTime: AT.toISOString(),
  time: 'Thu 8:00 PM',
  members: [HOST],
  guests: [],
  votes: [],
  ...extra,
});

const props = (flock) => {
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
  });
};

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
});
afterEach(() => {
  jest.useRealTimers();
});

describe('the Going row names everyone it counts', () => {
  test('an invitee who has not answered and one who said no are on the row, each with a word', () => {
    const flock = plan({ members: [HOST, { id: 13, name: 'Maya Brooks', status: 'invited' }, { id: 14, name: 'Priya Shah', status: 'declined' }] });
    render(React.createElement(FlockDetail, props(flock)));
    expect(screen.getByRole('heading', { name: 'Going (1 of 3)' })).toBeInTheDocument();
    expect(screen.getByText('Maya')).toBeInTheDocument();
    expect(screen.getByText('Invited')).toBeInTheDocument();
    expect(screen.getByText('Priya')).toBeInTheDocument();
    expect(screen.getByText("Can't go")).toBeInTheDocument();
  });

  test('a roster read that kept only the accepted still names them, from notGoing', () => {
    const flock = plan({
      members: [HOST],
      askedIds: ['9', '13'],
      notGoing: [{ id: 13, name: 'Maya Brooks', image: null, status: 'invited' }],
    });
    render(React.createElement(FlockDetail, props(flock)));
    expect(screen.getByRole('heading', { name: 'Going (1 of 2)' })).toBeInTheDocument();
    expect(screen.getByText('Maya')).toBeInTheDocument();
    expect(screen.getByText('Invited')).toBeInTheDocument();
  });

  test('a link guest who said no is on the row with the same word, and one who is going reads Guest', () => {
    const flock = plan({
      guests: [
        { id: 'guest:1', guestId: 1, name: 'Riley Cole', status: 'declined', isGuest: true },
        { id: 'guest:2', guestId: 2, name: 'Devon Park', status: 'accepted', isGuest: true },
      ],
    });
    render(React.createElement(FlockDetail, props(flock)));
    expect(screen.getByRole('heading', { name: 'Going (2 of 3)' })).toBeInTheDocument();
    expect(screen.getByText('Riley')).toBeInTheDocument();
    expect(screen.getByText("Can't go")).toBeInTheDocument();
    expect(screen.getByText('Devon')).toBeInTheDocument();
    expect(screen.getByText('Guest')).toBeInTheDocument();
  });

  test('every person the heading counts has one face', () => {
    const flock = plan({
      members: [HOST, { id: 13, name: 'Maya Brooks', status: 'accepted' }],
      askedIds: ['9', '13', '14'],
      notGoing: [{ id: 14, name: 'Priya Shah', image: null, status: 'declined' }],
      guests: [{ id: 'guest:1', guestId: 1, name: 'Riley Cole', status: 'declined', isGuest: true }],
    });
    render(React.createElement(FlockDetail, props(flock)));
    expect(screen.getByRole('heading', { name: 'Going (2 of 4)' })).toBeInTheDocument();
    for (const first of ['Casey', 'Maya', 'Priya', 'Riley']) expect(screen.getAllByText(first)).toHaveLength(1);
    expect(screen.getAllByText("Can't go")).toHaveLength(2);
  });

  test('the host with invitees out is not told it is just them', () => {
    render(React.createElement(FlockDetail, props(plan({ members: [HOST, { id: 13, name: 'Maya Brooks', status: 'invited' }] }))));
    expect(screen.queryByText(/Just you so far/)).toBeNull();
  });

  test('the host alone, with nobody else asked, still reads just you', () => {
    render(React.createElement(FlockDetail, props(plan())));
    expect(screen.getByText(/Just you so far/)).toBeInTheDocument();
    expect(screen.queryByText('Invited')).toBeNull();
  });
});

describe('notGoingPeople', () => {
  test('keeps the asked who are not in, drops the accepted and the blocked', () => {
    const server = [
      { id: 9, name: 'Casey Hart', status: 'accepted' },
      { id: 13, name: 'Maya Brooks', status: 'invited', profile_image_url: 'https://img/maya.jpg' },
      { id: 14, name: 'Priya Shah', status: 'declined' },
      { id: 15, name: 'Riley Cole', status: 'invited' },
    ];
    expect(notGoingPeople(server, new Set(['15']))).toEqual([
      { id: 13, name: 'Maya Brooks', image: 'https://img/maya.jpg', status: 'invited' },
      { id: 14, name: 'Priya Shah', image: null, status: 'declined' },
    ]);
    expect(notGoingPeople(null)).toEqual([]);
  });

  test('both roster loaders store it beside askedIds', () => {
    expect(APP.split('notGoing: notGoingPeople(data.members, blockedIdsRef.current)').length - 1).toBe(2);
  });
});

describe('the invite sheet lists friends already on the plan', () => {
  test('a friend on the roster is shown with an answer word and nothing to tap', () => {
    const row = region(APP, 'const renderFlockInviteRow = useCallback', '}, [friendsPulses, colors]);');
    expect(row).toContain("friend.onPlan === 'accepted' ? 'Going'");
    expect(row).toContain(`friend.onPlan === 'declined' ? "Can't go" : 'Invited'`);
    expect(row).toContain('? <div key={friend.id} style={rowStyle}>{inner}</div>');
  });

  test('typing their name finds them there too', () => {
    const results = region(APP, 'const flockInviteResults = useMemo', 'const renderFlockInviteRow');
    expect(results).toContain('.concat(flockInviteOnPlan.filter(');
  });
});

describe('a plan chat opens without the Messages search', () => {
  test('entering a plan chat from anywhere closes and clears the shared search', () => {
    const effect = region(APP, 'const searchedChatRef = useRef(null);', '}, [currentScreen, selectedFlockId]);');
    expect(effect).toContain('useLayoutEffect(');
    expect(effect).toContain('setShowChatSearch(false);');
    expect(effect).toContain("setChatSearch('');");
  });

  test('the join toast has no exclamation mark', () => {
    expect(APP).not.toMatch(/Joined \$\{invite\?\.name \|\| '[^']*'\}!/);
  });
});
