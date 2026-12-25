// The Messages search, rendered from the screen's own parameter list.

const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, screen, cleanup, fireEvent } = require('@testing-library/react');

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

const invite = (id, name, over = {}) => ({
  id, name, host: 'Priya', hostId: 3, memberStatus: 'invited', memberCount: 2,
  time: 'Sun, 10:00 AM', venue: 'Ridge Trailhead', ...over,
});
const declined = (id, name) => ({ id, name, host: 'Priya', memberStatus: 'declined' });
const plan = (id, name) => ({ id, name, status: 'voting', memberCount: 3, venue: 'TBD', messages: [] });
const dm = (userId, name) => ({ userId, name, messages: [], unread: 0 });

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
    flockTileSwatch: () => ({ bg: '#000000', fg: '#ffffff' }),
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
    pendingFlockInvites: [invite(41, 'Sunday hike'), invite(42, 'Karaoke')],
    pinnedFlockIds: [],
    showChatSearch: true,
    styles: { card: {} },
  }, over);
  return props;
}

const show = (over) => render(React.createElement(ChatListScreen, listProps(over)));
// With no chats drawn, the count beside Pending invites is the only bare number.
const invitesCounted = () => screen.getByText(/^\d+$/).textContent;

afterEach(cleanup);

test('a word that names no invite leaves none on screen, and nothing was found', () => {
  show({ chatSearch: 'zebra' });
  expect(screen.queryByText('Sunday hike')).toBeNull();
  expect(screen.queryByText('Karaoke')).toBeNull();
  expect(screen.queryByText('Pending invites')).toBeNull();
  expect(screen.queryByRole('button', { name: /^Join / })).toBeNull();
  expect(screen.queryByTestId('google-maps-attribution')).toBeNull();
  expect(screen.getByText('No results found')).toBeInTheDocument();
});

test('the invite the word names stays, counted alone, and is what was found', () => {
  show({ chatSearch: 'HIKE' });
  expect(screen.getByText('Sunday hike')).toBeInTheDocument();
  expect(screen.queryByText('Karaoke')).toBeNull();
  expect(invitesCounted()).toBe('1');
  expect(screen.getByRole('button', { name: 'Join Sunday hike' })).not.toBeDisabled();
  expect(screen.getByRole('button', { name: 'Decline Sunday hike' })).not.toBeDisabled();
  expect(screen.queryByText('No results found')).toBeNull();
});

test('the Google Maps mark is for the invites on screen', () => {
  const pendingFlockInvites = [invite(41, 'Sunday hike', { venue: 'TBD' }), invite(42, 'Karaoke', { venue: 'The Vault' })];
  show({ chatSearch: 'hike', pendingFlockInvites });
  expect(screen.getByText('Sunday hike')).toBeInTheDocument();
  expect(screen.queryByTestId('google-maps-attribution')).toBeNull();
  cleanup();
  show({ chatSearch: 'karaoke', pendingFlockInvites });
  expect(screen.getByTestId('google-maps-attribution')).toBeInTheDocument();
});

test('a chat the word names shows without the invites it does not', () => {
  show({ chatSearch: 'sam', directMessages: [dm(5, 'Sam')], flocks: [plan(7, 'Samba night'), plan(8, 'Trivia')] });
  expect(screen.getByText('Sam')).toBeInTheDocument();
  expect(screen.getByText('Samba night')).toBeInTheDocument();
  expect(screen.queryByText('Trivia')).toBeNull();
  expect(screen.queryByText('Pending invites')).toBeNull();
  expect(screen.queryByText('Sunday hike')).toBeNull();
  expect(screen.queryByText('No results found')).toBeNull();
});

test('a declined invite the word names is what was found', () => {
  show({ chatSearch: 'bowl', pendingFlockInvites: [], declinedFlockInvites: [declined(51, 'Bowling'), declined(52, 'Brunch')] });
  expect(screen.getByRole('button', { name: 'Join Bowling' })).toBeInTheDocument();
  expect(screen.queryByText('Brunch')).toBeNull();
  expect(screen.queryByText('No results found')).toBeNull();
});

test('with no word, every invite shows over the empty inbox', () => {
  show({ chatSearch: '' });
  expect(screen.getByText('Sunday hike')).toBeInTheDocument();
  expect(screen.getByText('Karaoke')).toBeInTheDocument();
  expect(invitesCounted()).toBe('2');
  expect(screen.getByTestId('google-maps-attribution')).toBeInTheDocument();
  expect(screen.getByText('No conversations yet')).toBeInTheDocument();
  expect(screen.queryByText('No results found')).toBeNull();
});

test('closing the search with its button brings back what the word hid', () => {
  function Held() {
    const [chatSearch, setChatSearch] = React.useState('zebra');
    const [showChatSearch, setShowChatSearch] = React.useState(true);
    return React.createElement(ChatListScreen, listProps({ chatSearch, setChatSearch, showChatSearch, setShowChatSearch }));
  }
  render(React.createElement(Held));
  expect(screen.queryByText('Sunday hike')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Search chats' }));
  expect(screen.getByText('Sunday hike')).toBeInTheDocument();
  expect(screen.getByText('Karaoke')).toBeInTheDocument();
  expect(screen.queryByText('No results found')).toBeNull();
});
