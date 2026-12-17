// What the app does when the server refuses a message because the two are not
// friends: the words go again on a friend request. sendWithRequest is lifted
// out of App.js by source and run, the way dmNewThreadSurvivesRefresh does it.
import { asWaiting, canGoWithRequest, firstMessageOutcome } from '../lib/firstMessage';

const fs = require('fs');
const path = require('path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');
const source = (() => {
  const start = APP.indexOf('  const sendWithRequest = useCallback(');
  const end = APP.indexOf('\n  }, [applyRelationship, settleFromServer, needsEmailVerification, showToast]);', start);
  if (start === -1 || end === -1) throw new Error('sendWithRequest is not in App.js as expected');
  return APP.slice(start, APP.indexOf('\n', end + 1));
})();

const TEXT = { text: 'hi, it is Ada', message_type: 'text', client_id: 'c1' };

function harness({ answer, reject, verify = false, newsMeanwhile = false, cancelledMeanwhile = false } = {}) {
  const state = {
    threads: [{ userId: 8, name: 'Bea', image: null, messages: [{ id: 'temp-1', clientId: 'c1', text: TEXT.text, pending: true }] }],
    notConnected: {}, toasts: [], requests: [], relations: [], settled: [], resent: [], listReads: 0,
  };
  const written = { now: 3, at: new Map() };
  const cancelled = new Map();
  const set = (key) => (next) => { state[key] = typeof next === 'function' ? next(state[key]) : next; };
  const scope = {
    useCallback: (fn) => fn,
    canGoWithRequest,
    firstMessageOutcome,
    asWaiting,
    setDirectMessages: set('threads'),
    setDmNotConnected: set('notConnected'),
    directMessagesRef: { get current() { return state.threads; } },
    relationshipWrittenRef: { current: written },
    firstMessageCancelledRef: { current: cancelled },
    sendFriendRequest: (id, first) => {
      state.requests.push([id, first]);
      if (newsMeanwhile) written.at.set(String(id), 4);
      if (cancelledMeanwhile) cancelled.set(String(id), Date.now());
      return reject ? Promise.reject(reject) : Promise.resolve(answer);
    },
    applyRelationship: (user, status) => state.relations.push([user.id, status]),
    settleFromServer: (user) => state.settled.push(user.id),
    needsEmailVerification: () => verify,
    userMessage: (err, fallback) => (err.userFacing ? err.message : fallback),
    showToast: (text) => state.toasts.push(text),
    transmitDmRef: { current: (id, payload) => state.resent.push([id, payload]) },
    loadDmConversationsRef: { current: () => { state.listReads += 1; } },
  };
  // eslint-disable-next-line no-new-func
  const send = new Function(...Object.keys(scope), `${source}\nreturn sendWithRequest;`)(...Object.values(scope));
  return { state, send, bubble: () => state.threads[0].messages[0] };
}

test('the words go on the request, and the bubble waits', async () => {
  const h = harness({ answer: { status: 'pending', first_message: 'held' } });
  await h.send(8, 'temp-1', TEXT);
  expect(h.state.requests).toEqual([[8, { message: TEXT.text, client_id: 'c1' }]]);
  expect(h.bubble()).toMatchObject({ waiting: true, pending: false, failed: false });
  expect(h.state.relations).toEqual([[8, 'pending']]);
  expect(h.state.notConnected).toEqual({});
  expect(h.state.toasts).toEqual([]);
});

test('they had already asked: friends now, and the message goes the ordinary way once', async () => {
  const h = harness({ answer: { status: 'accepted' } });
  await h.send(8, 'temp-1', TEXT);
  expect(h.state.relations).toEqual([[8, 'accepted']]);
  expect(h.state.threads[0].messages).toEqual([]);
  expect(h.state.resent).toEqual([[8, { ...TEXT, afterAccept: true }]]);
  // Refused again all the same, it stops there.
  const again = harness({ answer: { status: 'accepted' } });
  await again.send(8, 'temp-1', { ...TEXT, afterAccept: true });
  expect(again.state.requests).toEqual([]);
  expect(again.bubble().failed).toBe(true);
});

test('an accept that came in first is not written over by the answer', async () => {
  const h = harness({ answer: { status: 'pending', first_message: 'held' }, newsMeanwhile: true });
  await h.send(8, 'temp-1', TEXT);
  expect(h.state.relations).toEqual([]);
  expect(h.state.settled).toEqual([8]);
});

test('a photo cannot ride on a request, so nobody is asked and the screen says how to start', async () => {
  const h = harness();
  await h.send(8, 'temp-1', { text: '', message_type: 'image', image_url: 'x', client_id: 'c1' });
  expect(h.state.requests).toEqual([]);
  expect(h.state.notConnected).toEqual({ 8: true });
  expect(h.bubble().failed).toBe(true);
});

test('an earlier message is already waiting: said, and the list is read for it', async () => {
  const h = harness({ answer: { status: 'pending', first_message: 'already' } });
  await h.send(8, 'temp-1', TEXT);
  expect(h.bubble().failed).toBe(true);
  expect(h.state.toasts).toHaveLength(1);
  expect(h.state.listReads).toBe(1);
});

test('a server that took the request and not the words leaves the bubble saying so', async () => {
  const h = harness({ answer: { status: 'pending' } });
  await h.send(8, 'temp-1', TEXT);
  expect(h.bubble().failed).toBe(true);
  expect(h.state.notConnected).toEqual({ 8: true });
});

test('a refusal is said once, in the server\'s words', async () => {
  const h = harness({ reject: { message: "That doesn't fit our community guidelines.", userFacing: true } });
  await h.send(8, 'temp-1', TEXT);
  expect(h.bubble().failed).toBe(true);
  expect(h.state.toasts).toEqual(["That doesn't fit our community guidelines."]);
});

test('an unconfirmed address gets the sheet, and no toast', async () => {
  const h = harness({ reject: { message: 'x' }, verify: true });
  await h.send(8, 'temp-1', TEXT);
  expect(h.bubble().failed).toBe(true);
  expect(h.state.toasts).toEqual([]);
});

test('accepted in the same instant: the copy that is already here is not sent again', async () => {
  const h = harness({ answer: { status: 'accepted' } });
  h.state.threads[0].messages.push({ id: 41, clientId: 'c1', text: TEXT.text });
  await h.send(8, 'temp-1', TEXT);
  expect(h.state.threads[0].messages.map((m) => m.id)).toEqual([41]);
  expect(h.state.resent).toEqual([]);
});

// The rules that live in App.js around it, read in its source.
test('a refusal that does not name its send is never taken for one', () => {
  expect(APP).toContain('if (NOT_CONNECTED_HINT.test(message) && data.client_id) {');
  expect(APP).not.toContain('inFlight[0]');
});

test('a chat opened with somebody new reads the list, for a message already waiting with them', () => {
  const open = APP.slice(APP.indexOf('const startNewDmWithUser = useCallback('));
  expect(open.slice(0, open.indexOf('\n  }, ['))).toContain("if (friendStatusesRef.current[user.id] !== 'accepted' && loadDmConversationsRef.current) loadDmConversationsRef.current();");
});

test('cancelled from Sent while the answer was out: the bubble goes, and the list is asked', async () => {
  const h = harness({ answer: { status: 'pending', first_message: 'held' }, cancelledMeanwhile: true });
  await h.send(8, 'temp-1', TEXT);
  expect(h.state.threads[0].messages).toEqual([]);
  expect(h.state.listReads).toBe(1);
});

test('a list asked for before a cancel does not bring the message back', () => {
  const cancel = APP.slice(APP.indexOf('await cancelFriendRequest(userId);'));
  expect(cancel.slice(0, 1600)).toMatch(/firstMessageCancelledRef\.current\.set\(String\(userId\), Date\.now\(\)\);\s+setDirectMessages\(prev => dropWaiting/);
  expect(APP).toContain('|| askedAt <= (firstMessageCancelledRef.current.get(String(id)) || 0)');
});
