/** The night-of question goes when the plan starts or ends, on both screens that carry it. */
const React = require('react');
const { render, screen, cleanup } = require('@testing-library/react');

jest.mock('../services/api', () => ({
  __esModule: true,
  isOffline: jest.fn(() => false),
  isLoggedIn: jest.fn(() => false),
  BASE_URL: 'http://test.invalid',
  submitVenueFeedback: jest.fn(),
  getTableSummaries: jest.fn(() => Promise.resolve({})),
  getTableSummary: jest.fn(() => Promise.resolve(null)),
}));
jest.mock('../services/socket', () => ({
  leaveFlock: jest.fn(),
  getSocket: jest.fn(() => ({ connected: true })),
}));
jest.mock('../services/firebase', () => ({
  getNotificationStatus: jest.fn(() => 'granted'),
  requestNotificationPermission: jest.fn(),
}));

const ChatDetail = require('../screens/ChatDetail').default;
const FlockDetail = require('../screens/FlockDetail').default;
const { stillInAsked } = require('../lib/planNight');
const { chatDefaults, flockDetailProps } = require('./helpers/screenProps.cjs');

const inMinutes = (m) => new Date(Date.now() + m * 60000).toISOString();
const plan = (minutes, extra = {}) => ({
  id: 1, name: 'Friday', host: 'Ava', creatorId: 9, status: 'confirmed', venue: 'The Vault', time: 'Tonight',
  eventTime: inMinutes(minutes),
  members: [{ id: 9, name: 'Ava', status: 'accepted' }, { id: 2, name: 'Ben', status: 'accepted', reconfirmed: true }],
  guests: [], votes: [], messages: [], memberCount: 2,
  reconfirm: { open: true, me: false, count: 1, total: 2, deadline: inMinutes(minutes) },
  ...extra,
});

const asked = (flock) => {
  render(React.createElement(ChatDetail, { ...chatDefaults(), billSplit: [], getSelectedFlock: () => flock, selectedFlockId: 1 }));
  const chat = !!screen.queryByRole('button', { name: "I'm still in" });
  cleanup();
  render(React.createElement(FlockDetail, flockDetailProps(flock, { authUser: { id: 9 } })));
  const page = !!screen.queryByText(/still in tonight/);
  const tick = !!screen.queryByText('Still in');
  cleanup();
  return [chat, page, tick];
};

test('asked before the plan, and gone once it starts, is done or is called off', () => {
  expect(asked(plan(10))).toEqual([true, true, true]);
  expect(asked(plan(-5))).toEqual([false, false, false]);
  expect(asked(plan(10, { status: 'completed' }))).toEqual([false, false, false]);
  expect(asked(plan(10, { status: 'cancelled' }))).toEqual([false, false, false]);
});

test("an answer heard before the deadline is known goes by the plan's own time", () => {
  const reconfirm = { open: true, count: 1, total: 2, deadline: null };
  expect(stillInAsked(plan(10, { reconfirm }))).toBe(true);
  expect(stillInAsked(plan(-5, { reconfirm }))).toBe(false);
});
