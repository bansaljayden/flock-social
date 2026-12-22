// Rendered for real, from the screen's own parameter list, the same way endedPlanAsks
// renders the plan screen.

const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, screen, fireEvent, cleanup, within } = require('@testing-library/react');

const ChatListScreen = require('../screens/ChatListScreen').default;

const SRC = fs.readFileSync(path.join(__dirname, '..', 'screens', 'ChatListScreen.js'), 'utf8').replace(/\r\n/g, '\n');

const PARAMS = (() => {
  const start = SRC.indexOf('export default function ChatListScreen({');
  const end = SRC.indexOf('}) {', start);
  return SRC.slice(start, end)
    .split('\n')
    .slice(1)
    .map((l) => l.replace(/\/\/.*$/, '').trim())
    .filter(Boolean)
    .flatMap((l) => l.split(','))
    .map((s) => s.trim())
    .filter(Boolean);
})();

const invite = (id, name) => ({
  id, name, host: 'Ava', hostId: 3, memberStatus: 'invited', memberCount: 3,
  time: 'Fri, 9:00 PM', venue: 'The Vault',
});

function listProps(over = {}) {
  const props = {};
  for (const name of PARAMS) props[name] = jest.fn();
  Object.assign(props, {
    EmptyMark: () => null,
    ListSkeleton: () => null,
    SearchInputLocal: () => null,
    BottomNav: () => null,
    SafetyButton: () => null,
    messagePreview: () => '',
    conversationStamp: () => '',
    flockTileInitial: (n) => (n || '?')[0],
    flockTileSwatch: () => '#000000',
    chatListSearchRef: { current: null },
    chatSearch: '',
    colors: {},
    acceptingInviteId: null,
    declinedFlockInvites: [],
    directMessages: [],
    dmsError: '',
    dmsLoading: false,
    editingFlockList: false,
    feedScroll: { chat: { ref: { current: null }, onScroll: () => {} } },
    flockOrder: [],
    flocks: [],
    flocksError: '',
    flocksLoading: false,
    getRelativeTime: () => '',
    highlightedInviteId: null,
    pendingFlockInvites: [invite(41, 'Budget night'), invite(42, 'Karaoke')],
    pinnedFlockIds: [],
    showChatSearch: false,
    styles: { card: {} },
  }, over);
  return props;
}

const cardOf = (name) => screen.getByText(name).closest('[style]').parentElement;

afterEach(cleanup);

test('the parameter list was read, and it takes the join in flight', () => {
  expect(PARAMS.length).toBeGreaterThan(30);
  expect(PARAMS).toContain('acceptingInviteId');
  expect(PARAMS).toContain('pendingFlockInvites');
});

test('with nothing in flight, both invites can be answered', () => {
  const p = listProps();
  render(React.createElement(ChatListScreen, p));
  const accepts = screen.getAllByRole('button', { name: /^Join / });
  const declines = screen.getAllByRole('button', { name: /^Decline / });
  expect(accepts).toHaveLength(2);
  for (const b of [...accepts, ...declines]) expect(b).not.toBeDisabled();
  fireEvent.click(accepts[0]);
  expect(p.handleAcceptFlockInvite).toHaveBeenCalledWith(41);
  expect(screen.queryByText('Joining…')).toBeNull();
});

test('an invite says Join and Decline in words, each named for its plan', () => {
  const p = listProps();
  render(React.createElement(ChatListScreen, p));
  const join = screen.getByRole('button', { name: 'Join Budget night' });
  const decline = screen.getByRole('button', { name: 'Decline Budget night' });
  expect(join).toHaveTextContent(/^Join$/);
  expect(decline).toHaveTextContent(/^Decline$/);
  for (const b of [join, decline]) {
    expect(b.querySelector('svg')).toBeNull();
    expect(b).toHaveClass('hit44');
  }
  fireEvent.click(decline);
  expect(p.handleDeclineFlockInvite).toHaveBeenCalledWith(41);
  expect(p.handleAcceptFlockInvite).not.toHaveBeenCalled();
});

test('the tapped card says it is joining, in place of its details', () => {
  render(React.createElement(ChatListScreen, listProps({ acceptingInviteId: 41 })));
  const status = screen.getByRole('status');
  expect(status).toHaveTextContent('Joining…');
  // On the card that was tapped, not the other one.
  expect(cardOf('Budget night')).toContainElement(status);
  expect(within(cardOf('Karaoke')).queryByText('Joining…')).toBeNull();
  expect(within(cardOf('Karaoke')).getByText(/Fri, 9:00 PM/)).toBeInTheDocument();
});

test('no invite button takes a tap while a join is out', () => {
  const p = listProps({ acceptingInviteId: 41 });
  render(React.createElement(ChatListScreen, p));
  const buttons = [
    ...screen.getAllByRole('button', { name: /^Join / }),
    ...screen.getAllByRole('button', { name: /^Decline / }),
  ];
  expect(buttons).toHaveLength(4);
  for (const b of buttons) {
    expect(b).toBeDisabled();
    fireEvent.click(b);
  }
  expect(p.handleAcceptFlockInvite).not.toHaveBeenCalled();
  expect(p.handleDeclineFlockInvite).not.toHaveBeenCalled();
});

test('a declined plan being re-joined says so, and the others wait', () => {
  const declined = [
    { id: 51, name: 'Bowling', host: 'Ava', memberStatus: 'declined' },
    { id: 52, name: 'Brunch', host: 'Ava', memberStatus: 'declined' },
  ];
  const p = listProps({ pendingFlockInvites: [], declinedFlockInvites: declined, acceptingInviteId: 51 });
  render(React.createElement(ChatListScreen, p));
  const joining = screen.getByRole('button', { name: 'Joining Bowling' });
  expect(joining).toHaveTextContent('Joining…');
  expect(joining).toBeDisabled();
  const other = screen.getByRole('button', { name: 'Join Brunch' });
  expect(other).toBeDisabled();
  fireEvent.click(other);
  expect(p.handleRejoinDeclinedFlock).not.toHaveBeenCalled();
});

test('App.js hands the screen the join in flight', () => {
  const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');
  const i = APP.indexOf('const chatListScreenProps = {');
  const block = APP.slice(i, APP.indexOf('};', i));
  expect(block).toMatch(/\n\s+acceptingInviteId,\n/);
});
