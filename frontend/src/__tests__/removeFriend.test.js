/** Remove friend, from the person card: what goes, what stays, and what a refusal says. */
const fs = require('fs');
const path = require('path');
const { readUntilQuiet } = require('../lib/readUntilQuiet');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('App.js');

const slice = (from, to) => {
  const start = APP.indexOf(from);
  const end = APP.indexOf(to, start);
  if (start === -1 || end === -1) throw new Error(`not in App.js: ${start === -1 ? from : to}`);
  return APP.slice(start, end + to.length);
};
const lift = (src, name, scope) => {
  return new Function(...Object.keys(scope), `${src}\nreturn ${name};`)(...Object.values(scope));
};
const REMOVE = slice('  const confirmProfileRemove = useCallback(', '}, [userProfileTarget, applyRelationship, refreshFriendCount, refreshFriendsPulses, showToast]);');
const PULSES = slice('  const friendsPulseSeqRef = useRef(0);', '}, []);');
const LISTENER = slice('const unsubscribe = onAvailabilityUpdated(', '\n    });');
const OPEN = slice('  const openUserProfile = useCallback(', '}, [settleFromServer]);');
const WRITER = slice('  const applyRelationship = useCallback(', '}, [refreshFriendCount]);');
const CARD = slice('{userProfileTarget && (', '{paywallTrigger && (');

const userMessage = (err, fallback) => (err && (err.userFacing || err.isNetworkError || err.sessionExpired) && err.message ? err.message : fallback);
const bo = { id: 2, name: 'Bo', image: 'bo.jpg' };

function card({ answer = () => Promise.resolve({ message: 'Removed' }) } = {}) {
  const state = {
    step: 'ask',
    target: bo,
    statuses: { 2: 'accepted', 3: 'accepted' },
    pulses: [{ id: '2', name: 'Bo' }, { id: 3, name: 'Cy' }],
    invitable: [{ id: 2, name: 'Bo' }, { id: 3, name: 'Cy' }],
  };
  const calls = { api: [], toasts: [], counted: 0, pulsesRead: 0, steps: [] };
  const set = (key) => (next) => { state[key] = typeof next === 'function' ? next(state[key]) : next; };
  const scope = {
    useCallback: (fn) => fn,
    userProfileTarget: bo,
    removeFriend: (id) => { calls.api.push(id); return answer(); },
    setProfileRemoveStep: (next) => { calls.steps.push(next); state.step = next; },
    setUserProfileTarget: set('target'),
    setFriendStatuses: set('statuses'),
    setPendingRequests: () => {},
    setOutgoingRequests: () => {},
    setFriendsPulses: set('pulses'),
    setFlockInviteAllFriends: set('invitable'),
    blockedIdsRef: { current: new Set() },
    relationshipWrittenRef: { current: { now: 0, at: new Map() } },
    refreshFriendCount: () => { calls.counted += 1; },
    refreshFriendsPulses: () => { calls.pulsesRead += 1; },
    showToast: (message, type) => calls.toasts.push(type ? [message, type] : [message]),
    userMessage,
  };
  return { state, calls, remove: lift(`${WRITER}\n${REMOVE}`, 'confirmProfileRemove', scope) };
}

test('a removal takes them off every friends list, reads the count again and closes the card', async () => {
  const { state, calls, remove } = card();
  await remove();
  expect(calls.api).toEqual([2]);
  expect(state.statuses).toEqual({ 2: 'none', 3: 'accepted' });
  expect(state.pulses.map((p) => p.name)).toEqual(['Cy']);
  expect(state.invitable.map((f) => f.name)).toEqual(['Cy']);
  expect(calls.counted).toBe(1);
  expect(calls.pulsesRead).toBe(1);
  expect(calls.toasts).toEqual([['Bo removed']]);
  expect(calls.steps).toEqual(['working', null]);
  expect(state.target).toBeNull();
});

/** The app's own Tonight read and its listener, over one list, with each answer given by hand. */
function tonight() {
  const reads = [];
  const state = { shown: null };
  const { refresh, hear } = new Function(
    'useCallback', 'useRef', 'takeBootRead', 'getFriendsAvailability', 'readUntilQuiet', 'setFriendsPulses', 'onAvailabilityUpdated',
    `${PULSES}\nlet hear;\n${LISTENER.replace('const unsubscribe = onAvailabilityUpdated(', 'hear = (')}\nreturn { refresh: refreshFriendsPulses, hear };`
  )(
    (fn) => fn, (current) => ({ current }), () => null,
    () => new Promise((done) => reads.push((friends) => done({ friends }))),
    readUntilQuiet,
    (next) => { state.shown = typeof next === 'function' ? next(state.shown || []) : next; },
  );
  return { reads, state, refresh, hear };
}
const settle = () => new Promise((done) => setTimeout(done, 0));

test('a Tonight read that began before the removal does not bring them back', async () => {
  const { reads, state, refresh } = tonight();
  const both = [refresh(), refresh()];
  reads[1]([{ id: 3 }]);
  reads[0]([{ id: 2 }, { id: 3 }]);
  await Promise.all(both);
  expect(state.shown).toEqual([{ id: 3 }]);
});

test('nor does one under way when the other person did the removing', async () => {
  const { reads, state, refresh, hear } = tonight();
  const reading = refresh();
  hear({ userId: 2, status: null });
  reads[0]([{ id: 2, status: 'down' }, { id: 3, status: 'down' }]);
  await settle();
  expect(state.shown).toEqual([]);
  expect(reads).toHaveLength(2);
  reads[1]([{ id: 3, status: 'down' }]);
  await reading;
  expect(state.shown.map((f) => f.id)).toEqual([3]);
});

test('a friendship that is already over closes the same way', async () => {
  const { state, calls, remove } = card({
    answer: () => Promise.reject(Object.assign(new Error('No friendship found'), { userFacing: true, status: 404 })),
  });
  await remove();
  expect(state.statuses[2]).toBe('none');
  expect(calls.toasts).toEqual([['Bo removed']]);
  expect(state.target).toBeNull();
});

test('a failure changes nothing, says so, and leaves the question open', async () => {
  const { state, calls, remove } = card({ answer: () => Promise.reject(new TypeError('reading id')) });
  await remove();
  expect(state.statuses[2]).toBe('accepted');
  expect(state.pulses).toHaveLength(2);
  expect(calls.counted).toBe(0);
  expect(calls.toasts).toEqual([["Couldn't remove Bo. Try again.", 'error']]);
  expect(state.step).toBe('ask');
  expect(state.target).toBe(bo);
});

test('an ended session leaves the sign-in page to say so', async () => {
  const { calls, remove } = card({
    answer: () => Promise.reject(Object.assign(new Error('Your session has expired.'), { sessionExpired: true, status: 401 })),
  });
  await remove();
  expect(calls.toasts).toEqual([]);
});

describe('opening the card', () => {
  const open = (known) => {
    const asked = [];
    const noop = () => {};
    lift(OPEN, 'openUserProfile', {
      useCallback: (fn) => fn,
      friendStatusesRef: { current: known },
      settleFromServer: (user) => asked.push(user),
      getUserCard: () => new Promise(() => {}),
      setProfileBlockStep: noop,
      setProfileBlocking: noop,
      setProfileRemoveStep: noop,
      setUserProfileTarget: noop,
      setUserProfileCard: noop,
    })(bo);
    return asked;
  };

  test('asks where they stand only when this phone does not know', () => {
    expect(open({})).toEqual([{ id: 2, name: 'Bo', profile_image_url: 'bo.jpg' }]);
    expect(open({ 2: 'accepted' })).toEqual([]);
    expect(open({ 2: 'none' })).toEqual([]);
  });
});

describe('the row on the card', () => {
  test('is offered to a friend, above Report, and asks before it removes', () => {
    const row = CARD.indexOf("{friendStatuses[userProfileTarget.id] === 'accepted' && (");
    expect(row).toBeGreaterThan(-1);
    expect(CARD.indexOf("onClick={() => setProfileRemoveStep('ask')}")).toBeGreaterThan(row);
    expect(CARD.indexOf("contentType: 'profile'")).toBeGreaterThan(row);
    expect(CARD.match(/onClick=\{confirmProfileRemove\}/g)).toHaveLength(1);
    expect(CARD.indexOf('onClick={confirmProfileRemove}')).toBeLessThan(row);
  });

  test('the card cannot be closed or dragged away while the removal is out', () => {
    expect(APP).toContain("const profileSheetBusy = profileBlocking || profileRemoveStep === 'working';");
    expect(APP).toContain('useSheetDrag(closeUserProfile, { enabled: !profileSheetBusy })');
    expect(slice('const closeUserProfile = useCallback(', '[profileSheetBusy]);')).toContain('if (profileSheetBusy) return;');
  });
});
