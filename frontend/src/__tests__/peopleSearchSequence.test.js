/** The four people searches (invite, connect, Add Friends, New Message) share one debounced search. */
const fs = require('fs');
const path = require('path');
const { act, renderHook } = require('@testing-library/react');

jest.mock('../services/api', () => ({ searchUsers: jest.fn(), userMessage: (err, fallback) => fallback }));
const { searchUsers } = require('../services/api');
const usePeopleSearch = require('../hooks/usePeopleSearch').default;

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8');

function open() {
  const box = {};
  const answers = [];
  searchUsers.mockImplementation(() => new Promise((resolve, reject) => { answers.push({ resolve, reject }); }));
  const set = ['text', 'results', 'error', 'searching'].map((k) => (v) => { box[k] = v; });
  const { result } = renderHook(() => usePeopleSearch(...set));
  const type = (text) => act(() => { result.current(text); jest.advanceTimersByTime(400); });
  return { box, answers, type };
}

beforeEach(() => { jest.useFakeTimers(); searchUsers.mockReset(); });
afterEach(() => { jest.useRealTimers(); });

test('all four boxes use it, each with its own state', () => {
  expect(APP).toContain('const handleInviteSearch = usePeopleSearch(setInviteSearch, setInviteResults, setInviteSearchError, setInviteSearching);');
  expect(APP).toContain('const handleConnectSearch = usePeopleSearch(setConnectSearch, setConnectResults, setConnectSearchError, setConnectSearching);');
  expect(APP).toContain('const handleAddFriendsSearch = usePeopleSearch(setAddFriendsSearch, setAddFriendsResults, setAddFriendsError, setAddFriendsSearching);');
  expect(APP).toContain('const handleDmSearch = usePeopleSearch(setDmSearchText, setDmModalResults, setDmSearchError, setDmModalSearching);');
});

test('emptying the box clears the spinner, and the answer still out is dropped', async () => {
  const { box, answers, type } = open();
  type('ava');
  expect(box.searching).toBe(true);
  type('');
  expect(box).toEqual({ text: '', results: [], error: '', searching: false });
  await act(async () => { answers[0].resolve({ users: [{ id: 1 }] }); });
  expect(box.results).toEqual([]);
});

test('an overtaken answer or error changes nothing', async () => {
  const { box, answers, type } = open();
  type('a');
  type('av');
  type('ava');
  await act(async () => { answers[0].resolve({ users: [{ id: 1 }] }); answers[1].reject(new Error('down')); });
  expect(box).toEqual({ text: 'ava', error: '', searching: true });
  await act(async () => { answers[2].resolve({ users: [{ id: 3 }] }); });
  expect(box).toEqual({ text: 'ava', results: [{ id: 3 }], error: '', searching: false });
});

test('a failed search shows the error, not "No users found"', async () => {
  const { box, answers, type } = open();
  type('ava');
  await act(async () => { answers[0].reject(new Error('down')); });
  expect(box).toEqual({ text: 'ava', results: [], error: 'Search is not responding. Try again in a moment.', searching: false });
});
