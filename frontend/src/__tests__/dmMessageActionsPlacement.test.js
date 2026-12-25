/**
 * A long press opens a private chat message's actions inside the thread: under the message
 * while there is room, above it once the message box is in the way.
 */

const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, screen, fireEvent, within } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  __esModule: true,
  isOffline: jest.fn(() => false),
  sendFriendRequest: jest.fn(),
  trackDmVenueVote: jest.fn(),
  getDmMessageImage: jest.fn(),
}));
jest.mock('../services/socket', () => ({
  __esModule: true,
  dmStopSharingLocation: jest.fn(),
  dmVoteVenue: jest.fn(),
  getSocket: jest.fn(() => ({ connected: true })),
}));

const DmDetail = require('../screens/DmDetail').default;
const { dmDefaults } = require('./helpers/screenProps.cjs');

const DM_SOURCE = fs.readFileSync(path.join(__dirname, '..', 'screens', 'DmDetail.js'), 'utf8');

const COLORS = {
  navy: '#0d2847', navyBg: '#0d2847', navyMid: '#1b4a7a', navyMidBg: '#1b4a7a',
  steel: '#3d6b96', cream: '#f0ead8', creamDark: '#d9d0b8', red: '#b91c1c',
  textSecondary: '#5b6b7c', textTertiary: '#8a97a5',
};

// A 402 by 874 phone: the thread ends where the message box begins, 87 above the bottom edge.
const SCREEN_H = 874;
const THREAD_TOP = 104;
const BOX_TOP = 787;
const BAR_H = 44;

const theirs = (over = {}) => ({
  id: 200,
  sender: 'Sam',
  senderId: 7,
  text: 'Pizza or bistro tomorrow?',
  sentAt: '2026-09-05T19:59:00',
  message_type: 'text',
  reactions: [],
  ...over,
});

// App.js owns which message has its actions open.
function Thread({ messages, ...over }) {
  const [open, setOpen] = React.useState(null);
  return React.createElement(DmDetail, {
    ...dmDefaults(),
    colors: COLORS,
    dmReactions: ['❤️', '👍', '😂', '🔥'],
    selectedDm: { id: 7, userId: 7, name: 'Sam Diaz', profile_image_url: null, messages },
    showDmReactionPicker: open,
    setShowDmReactionPicker: setOpen,
    ...over,
  });
}

function longPress(container, id, box, threadEnd = BOX_TOP) {
  container.querySelector('.chat-scroller').getBoundingClientRect = () => ({ top: THREAD_TOP, bottom: threadEnd });
  const row = container.querySelector(`[data-message-id="${id}"]`);
  row.getBoundingClientRect = () => box;
  fireEvent.contextMenu(row);
  const bar = screen.getByRole('group', { name: 'Message actions' });
  return { bar, top: parseFloat(bar.style.top) };
}

describe('where a private chat message opens its actions', () => {
  const realHeight = window.innerHeight;
  beforeEach(() => { window.innerHeight = SCREEN_H; });
  afterEach(() => { window.innerHeight = realHeight; });

  test('the last message opens them above itself, clear of the message box', () => {
    const { container } = render(React.createElement(Thread, { messages: [theirs({ id: 199, text: 'Good. Bring water this time!' }), theirs()] }));
    const { top } = longPress(container, 200, { top: 760, bottom: BOX_TOP });
    expect(top + BAR_H).toBeLessThanOrEqual(760);
    expect(top).toBeGreaterThanOrEqual(THREAD_TOP);
  });

  test('a message with room under it still opens them under itself', () => {
    const { container } = render(React.createElement(Thread, { messages: [theirs({ id: 199, text: 'Good. Bring water this time!' }), theirs()] }));
    const { top } = longPress(container, 199, { top: 300, bottom: 327 });
    expect(top).toBeGreaterThanOrEqual(327);
    expect(top + BAR_H).toBeLessThanOrEqual(BOX_TOP);
  });

  test('a thread that ends higher, over the friend request panel, moves the line with it', () => {
    const threadEnd = 657;
    const { container } = render(React.createElement(Thread, { messages: [theirs()], dmNotConnected: { 7: true } }));
    expect(screen.getByText('Send a friend request')).toBeInTheDocument();
    const { top } = longPress(container, 200, { top: 630, bottom: threadEnd }, threadEnd);
    expect(top + BAR_H).toBeLessThanOrEqual(630);
  });

  test('a last message taller than the thread keeps them inside the thread, under the header', () => {
    const { container } = render(React.createElement(Thread, { messages: [theirs()] }));
    const { top } = longPress(container, 200, { top: -200, bottom: BOX_TOP });
    expect(top).toBeGreaterThanOrEqual(THREAD_TOP);
    expect(top + BAR_H).toBeLessThanOrEqual(BOX_TOP);
  });

  test('a message with no place on screen still gets its actions, mid-screen', () => {
    const { container } = render(React.createElement(Thread, { messages: [theirs()] }));
    const row = container.querySelector('[data-message-id="200"]');
    row.getBoundingClientRect = undefined;
    fireEvent.contextMenu(row);
    const top = parseFloat(screen.getByRole('group', { name: 'Message actions' }).style.top);
    expect(top).toBeGreaterThan(THREAD_TOP);
    expect(top + BAR_H).toBeLessThan(BOX_TOP);
  });
});

describe('how wide the actions bar may be', () => {
  test("a friend's message offers six actions", () => {
    const { container } = render(React.createElement(Thread, { messages: [theirs()] }));
    const { bar } = longPress(container, 200, { top: 300, bottom: 327 });
    expect(within(bar).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
      'React with ❤️', 'React with 👍', 'React with 😂', 'React with 🔥', 'Reply', 'Report',
    ]);
  });

  test('placed from the middle of the screen, it takes the width of its buttons, not the half beside it, and stops short of the edges', () => {
    const { container } = render(React.createElement(Thread, { messages: [theirs()] }));
    const { bar } = longPress(container, 200, { top: 300, bottom: 327 });
    expect(bar.style.left).toBe('50%');
    expect(bar.style.maxWidth).toBe('calc(100% - 24px)');
    // jsdom lays nothing out and drops the keyword, so the width is read as it is written.
    const from = DM_SOURCE.indexOf('aria-label="Message actions"');
    expect(from).toBeGreaterThan(-1);
    expect(DM_SOURCE.slice(from, DM_SOURCE.indexOf('{dmReactions.map(', from))).toContain("width: 'max-content'");
  });
});

describe('the thread the screen measures is still the one the keyboard follows', () => {
  test('a drag down at the end of the thread puts the keys away', () => {
    const { container } = render(React.createElement(Thread, { messages: [theirs()] }));
    const field = container.querySelector('.chat-composer-field');
    field.focus();
    expect(document.activeElement).toBe(field);
    const thread = container.querySelector('.chat-scroller');
    fireEvent.touchStart(thread, { touches: [{ clientX: 100, clientY: 300 }] });
    fireEvent.touchMove(thread, { touches: [{ clientX: 100, clientY: 360 }] });
    expect(document.activeElement).not.toBe(field);
  });
});
