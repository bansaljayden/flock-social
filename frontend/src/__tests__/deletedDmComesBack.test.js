/** A deleted private chat comes back for a message that was read before the list was. */

const mockNothing = () => {};
jest.mock('../services/api', () => ({ __esModule: true, isOffline: () => false }));
jest.mock('../services/firebase', () => ({
  __esModule: true,
  getNotificationStatus: () => 'granted',
  pushSetupStatus: (status) => status,
}));
jest.mock('../services/socket', () => ({
  __esModule: true,
  dmStopSharingLocation: mockNothing,
  dmVoteVenue: mockNothing,
  getSocket: () => ({ connected: true }),
}));

const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, screen, fireEvent } = require('@testing-library/react');
const DmDetail = require('../screens/DmDetail').default;
const { dmDefaults } = require('./helpers/screenProps.cjs');
const { noteDmHidden, wroteSinceHidden } = require('../lib/hiddenDms');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');
const between = (from, to) => {
  const start = APP.indexOf(from);
  expect(start).toBeGreaterThan(-1);
  return APP.slice(start, APP.indexOf(to, start));
};
const run = (src, scope) => new Function(...Object.keys(scope), src)(...Object.values(scope));

const AT = '2026-12-20T20:00:00.000Z';
const LATER = '2026-12-20T20:05:00.000Z';
const row = (over = {}) => ({ userId: 7, name: 'Sam', image: null, lastMessage: 'hi', lastMessageTime: AT, lastMessageIsYou: false, unread: 0, ...over });

async function readList(conversations, hidden = [7]) {
  const state = { hidden, threads: [] };
  const set = (key) => (next) => { state[key] = typeof next === 'function' ? next(state[key]) : next; };
  const load = run(`${between('const loadDmConversations = useCallback(() => {', '\n  loadDmConversationsRef.current')}\nreturn loadDmConversations;`, {
    useCallback: (fn) => fn,
    dmListReadSeqRef: { current: 0 },
    retractionsRef: { current: { seq: 0, log: [] } },
    retractedSince: () => null,
    setDmsLoading: mockNothing,
    setDmsError: mockNothing,
    takeBootRead: () => null,
    getDMConversations: async () => ({ conversations }),
    deletedDmUserIdsRef: { current: hidden },
    selectedDmIdRef: { current: null },
    setDeletedDmUserIds: set('hidden'),
    setDirectMessages: set('threads'),
    wroteSinceHidden,
  });
  await load();
  return state;
}

beforeEach(() => localStorage.clear());

test('deleting from the menu remembers the last message, and only a newer one brings the chat back', async () => {
  render(React.createElement(DmDetail, {
    ...dmDefaults(),
    selectedDm: { ...row(), messages: [{ id: 41, text: 'hi', sender: 'Sam', sentAt: AT }] },
    colors: {},
    selectedDmId: 7,
    showDeleteDmConfirm: true,
  }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  expect(JSON.parse(localStorage.getItem('flock_deleted_dms'))).toEqual([7]);

  expect((await readList([row()])).threads).toEqual([]);

  const back = await readList([row({ lastMessageTime: LATER })]);
  expect(back.threads.map((d) => d.userId)).toEqual([7]);
  expect(back.hidden).toEqual([]);
  expect(localStorage.getItem('flock_deleted_dms')).toBe('[]');
});

test('the newest stored message counts, not a stale row or a bubble still being sent', () => {
  noteDmHidden({ ...row(), messages: [{ id: 42, sentAt: LATER }, { id: 'temp-1', sentAt: '2027-01-01T00:00:00Z' }] });
  expect(wroteSinceHidden(row({ lastMessageTime: LATER }))).toBe(false);
  expect(wroteSinceHidden(row({ lastMessageTime: '2026-12-20T20:05:01Z' }))).toBe(true);
});

test('a chat deleted before times were kept still waits for an unread message', async () => {
  expect((await readList([row({ lastMessageTime: LATER })])).threads).toEqual([]);
  expect((await readList([row({ unread: 1 })])).threads).toHaveLength(1);
});

test('opening a deleted chat from its notification puts it back in Messages', () => {
  localStorage.setItem('flock_deleted_dms', '[7,9]');
  let hidden = [7, 9];
  const opened = [];
  const branch = between("} else if (intent.screen === 'dm' && intent.userId) {", "} else if (intent.screen === 'friends')");
  run(`if (false) {${branch}}`, {
    intent: { screen: 'dm', userId: 7 },
    setSelectedDmId: (id) => opened.push(id),
    setCurrentTab: mockNothing,
    setCurrentScreen: mockNothing,
    setDeletedDmUserIds: (next) => { hidden = next(hidden); },
  });
  expect(opened).toEqual([7]);
  expect(hidden).toEqual([9]);
  expect(localStorage.getItem('flock_deleted_dms')).toBe('[9]');
});
