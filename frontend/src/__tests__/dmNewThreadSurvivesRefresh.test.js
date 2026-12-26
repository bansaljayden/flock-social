/** Priya taps Message on a friend in Add Friends. */

import { asWaiting, foldWaiting } from '../lib/firstMessage';

const fs = require('fs');
const path = require('path');

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');

/* Source from a start index to the `;` that ends it at depth zero, skipping
   strings and comments. */
function toStatementEnd(start) {
  let i = APP.indexOf('=', start) + 1;
  let depth = 0;
  while (i < APP.length) {
    const ch = APP[i];
    const next = APP[i + 1];
    if (ch === '/' && next === '/') { i = APP.indexOf('\n', i); if (i === -1) break; continue; }
    if (ch === '/' && next === '*') { const end = APP.indexOf('*/', i + 2); i = end === -1 ? APP.length : end + 2; continue; }
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i += 1;
      while (i < APP.length) {
        if (APP[i] === '\\') { i += 2; continue; }
        if (APP[i] === quote) { i += 1; break; }
        i += 1;
      }
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
    else if (ch === ';' && depth === 0) return APP.slice(start, i + 1);
    i += 1;
  }
  throw new Error('unterminated declaration');
}
const declaration = (name) => {
  const start = APP.search(new RegExp(`^const ${name} = `, 'm'));
  if (start === -1) throw new Error(`no module-scope \`const ${name} =\` in App.js`);
  return toStatementEnd(start);
};
const callback = (name) => {
  const start = APP.indexOf(`  const ${name} = useCallback(`);
  if (start === -1) throw new Error(`no \`${name} = useCallback(\` in App.js`);
  return toStatementEnd(start);
};
function run(src, scope) {
  return new Function(...Object.keys(scope), src)(...Object.values(scope));
}

const H = (() => {
  const names = ['retractedSince', 'noteRetraction'];
  return new Function(`${names.map(declaration).join('\n')}\nreturn { ${names.join(', ')} };`)();
})();

const AT = '2026-09-26T20:00:00Z';
// A conversation as GET /api/dm lists it.
const conv = (userId, name, over = {}) => ({
  userId, name, image: null, lastMessage: 'hi', lastMessageTime: AT, lastMessageIsYou: false, unread: 0, ...over,
});

/** The DM list as FlockAppInner holds it, with the two callbacks that write it. */
function dmList({ threads = [], deleted = [] } = {}) {
  const state = { threads, deleted, selected: null, screen: 'main' };
  const reads = [];
  const noop = () => {};
  const retractionsRef = { current: { seq: 0, log: [] } };
  const set = (key) => (next) => { state[key] = typeof next === 'function' ? next(state[key]) : next; };
  const load = run(`${callback('loadDmConversations')}\nreturn loadDmConversations;`, {
    useCallback: (fn) => fn,
    dmListReadSeqRef: { current: 0 },
    setDmsLoading: noop,
    setDmsError: noop,
    getDMConversations: () => new Promise((resolve, reject) => { reads.push({ resolve, reject }); }),
    // No read primed at boot here, so every call goes to the wire
    // (bootListReads.test.js runs the primed case).
    takeBootRead: () => null,
    deletedDmUserIdsRef: { get current() { return state.deleted; } },
    setDeletedDmUserIds: set('deleted'),
    setDirectMessages: set('threads'),
    retractionsRef,
    retractedSince: H.retractedSince,
    // The thread last opened, as the render before the answer left it.
    selectedDmIdRef: { get current() { return state.selected; } },
    foldWaiting,
    waitingBubble: (w) => asWaiting({ id: `temp-first-${w.userId}`, text: w.message, clientId: w.clientId }, 1),
    dmOwnIdRef: { current: 1 },
    firstMessageCancelledRef: { current: new Map() },
  });
  const start = (user) => run(`${callback('startNewDmWithUser')}\nreturn startNewDmWithUser;`, {
    useCallback: (fn) => fn,
    // The list read it asks for is the refresh these tests drive by hand.
    loadDmConversationsRef: { current: null },
    retractionsRef,
    directMessages: state.threads,
    deletedDmUserIds: state.deleted,
    // Opening a thread asks nobody anything: a sendFriendRequest here is a
    // ReferenceError. Where the two stand is read, for the empty thread's line.
    friendStatusesRef: { current: {} },
    settleFromServer: noop,
    setDeletedDmUserIds: set('deleted'),
    setDirectMessages: set('threads'),
    setSelectedDmId: set('selected'),
    setShowNewDmModal: noop,
    setDmSearchText: noop,
    setDmModalResults: noop,
    setCurrentScreen: set('screen'),
  })(user);
  const block = (userId) => H.noteRetraction(retractionsRef, { senderId: String(userId) });
  return { state, reads, load, start, block };
}

const listed = (list) => list.state.threads.map((d) => d.userId);
const RIA = { id: 8, name: 'Ria', profile_image_url: 'https://img.test/ria.jpg' };

afterAll(() => localStorage.clear());

describe('a first message waiting on a friend request', () => {
  // It is on the request and not in the conversation, so the list does not
  // hold it and the server names it beside the list.
  const waiting = { userId: 9, name: 'Sam', image: null, message: 'hi Sam', clientId: 'c9', sentAt: AT };

  test('is in the list after a relaunch', async () => {
    const list = dmList({ threads: [] });
    const done = list.load();
    list.reads[0].resolve({ conversations: [conv(5, 'Bo')], waiting: [waiting] });
    await done;
    expect(listed(list).sort()).toEqual([5, 9]);
    const sam = list.state.threads.find((d) => d.userId === 9);
    expect(sam).toMatchObject({ name: 'Sam', lastMessage: 'hi Sam', lastMessageIsYou: true });
    expect(sam.messages[0]).toMatchObject({ text: 'hi Sam', waiting: true });
  });

  test('stays out when the person was hidden or blocked here', async () => {
    const hidden = dmList({ threads: [], deleted: [9] });
    const a = hidden.load();
    hidden.reads[0].resolve({ conversations: [], waiting: [waiting] });
    await a;
    expect(listed(hidden)).toEqual([]);
    const blocked = dmList({ threads: [] });
    const b = blocked.load();
    blocked.block(9);
    blocked.reads[0].resolve({ conversations: [], waiting: [waiting] });
    await b;
    expect(listed(blocked)).toEqual([]);
  });
});

describe('a thread started on this device and not stored yet', () => {
  test('is still there, and still open, after the reconnect re-reads the list', async () => {
    const list = dmList({ threads: [{ ...conv(5, 'Bo'), messages: [] }] });
    list.start(RIA);
    expect(list.state.selected).toBe(8);
    expect(list.state.screen).toBe('dmDetail');
    const started = list.state.threads.find((d) => d.userId === 8);

    // Back from Photos: the socket reconnects and the list is read again. The
    // server has nothing stored between these two, so it does not list them.
    const read = list.load();
    list.reads[0].resolve({ conversations: [conv(5, 'Bo')] });
    await read;

    expect(listed(list)).toEqual([8, 5]);
    // The very row, name and photo included: not rebuilt as "Unknown" by a
    // history read with no message from Ria to take them from.
    expect(list.state.threads[0]).toBe(started);
    expect(list.state.threads[0].name).toBe('Ria');
  });

  test('keeps a first message that failed to send, the only copy there is of it', async () => {
    const failed = { id: 1758920000123, text: 'here is the pic', sender: 'You', failed: true };
    const list = dmList({ threads: [{ userId: 8, name: 'Ria', image: null, messages: [failed], lastMessage: null, unread: 0, localOnly: true }] });
    const read = list.load();
    list.reads[0].resolve({ conversations: [] });
    await read;
    expect(list.state.threads[0].messages).toEqual([failed]);
  });

  test('is taken from the server the first time the server lists it, and treated as any other thread after', async () => {
    const list = dmList();
    list.start(RIA);
    const first = list.load();
    list.reads[0].resolve({ conversations: [conv(8, 'Ria', { lastMessage: 'here is the pic', lastMessageIsYou: true })] });
    await first;
    expect(listed(list)).toEqual([8]);
    expect(list.state.threads[0].localOnly).toBeUndefined();
    expect(list.state.threads[0].lastMessage).toBe('here is the pic');

    // Listed once, it is the server's to drop: an account deleted since is
    // not held on to.
    const second = list.load();
    list.reads[1].resolve({ conversations: [] });
    await second;
    expect(listed(list)).toEqual([]);
  });

  test('is not kept once it has been deleted here', async () => {
    const list = dmList();
    list.start(RIA);
    list.state.deleted = [8];
    const read = list.load();
    list.reads[0].resolve({ conversations: [] });
    await read;
    expect(listed(list)).toEqual([]);
  });

  test('is not kept once its person has been blocked, in either direction', async () => {
    const list = dmList();
    list.start(RIA);
    list.block(8);
    const read = list.load();
    list.reads[0].resolve({ conversations: [] });
    await read;
    expect(listed(list)).toEqual([]);
  });

  test('started after an unblock in the same session, it is kept, and a block after it still ends it', async () => {
    const list = dmList();
    // Blocked earlier in the session, unblocked from Settings (an unblock
    // logs nothing), and messaged again.
    list.block(8);
    list.start(RIA);
    const first = list.load();
    list.reads[0].resolve({ conversations: [] });
    await first;
    expect(listed(list)).toEqual([8]);

    list.block(8);
    const second = list.load();
    list.reads[1].resolve({ conversations: [] });
    await second;
    expect(listed(list)).toEqual([]);
  });

  test('left empty for another conversation, it goes on the next refresh, as it always did', async () => {
    // Message tapped on Ria, then on Bo, and nothing written to Ria. Kept, an
    // empty Ria thread sat in the Messages list until the app restarted.
    const list = dmList({ threads: [{ ...conv(5, 'Bo'), messages: [] }] });
    list.start(RIA);
    list.state.selected = 5;
    list.state.screen = 'dmDetail';
    const read = list.load();
    list.reads[0].resolve({ conversations: [conv(5, 'Bo')] });
    await read;
    expect(listed(list)).toEqual([5]);
  });

  test('empty, and a venue page away from its screen, it is still there to come back to', async () => {
    const list = dmList();
    list.start(RIA);
    // A venue card opened from the thread: another screen, the same thread.
    list.state.screen = 'venueDetail';
    const read = list.load();
    list.reads[0].resolve({ conversations: [] });
    await read;
    expect(listed(list)).toEqual([8]);
  });

  test('left for another conversation, it is kept while it holds a message that has not gone', async () => {
    const sending = { id: 'c-1', text: 'hey, it is Priya', sender: 'You', pending: true };
    const list = dmList({ threads: [{ userId: 8, name: 'Ria', image: null, messages: [sending], lastMessage: null, unread: 0, localOnly: true, startedAt: 0 }] });
    list.state.selected = 5;
    const read = list.load();
    list.reads[0].resolve({ conversations: [] });
    await read;
    expect(listed(list)).toEqual([8]);
    expect(list.state.threads[0].messages).toEqual([sending]);
  });
});

describe('a thread whose only stored message was unsent', () => {
  const { applyTakedownToDms } = new Function(
    `${['SERVER_ID_MAX', 'isServerId', 'sameContentId', 'applyTakedownToDms'].map(declaration).join('\n')}\nreturn { applyTakedownToDms };`,
  )();
  const unsend = (list, contentId) => { list.state.threads = applyTakedownToDms(list.state.threads, { contentType: 'dm', contentId }); };
  const refresh = async (list) => {
    const read = list.load();
    list.reads[list.reads.length - 1].resolve({ conversations: [] });
    await read;
  };

  test('stays while it is open, name and all, and goes once left', async () => {
    const list = dmList({ threads: [{ ...conv(9, 'Cy'), messages: [{ id: 40, text: 'hey' }] }] });
    list.state.selected = 9;
    unsend(list, 40);
    await refresh(list);
    expect(list.state.threads).toMatchObject([{ userId: 9, name: 'Cy', messages: [] }]);
    list.state.selected = 5;
    await refresh(list);
    expect(listed(list)).toEqual([]);
  });

  test('keeps your own message in it that did not send', async () => {
    const failed = { id: 'temp-1', text: 'hi Cy', sender: 'You', failed: true };
    const list = dmList({ threads: [{ ...conv(9, 'Cy'), messages: [{ id: 40, text: 'hey' }, failed] }] });
    unsend(list, 40);
    await refresh(list);
    expect(list.state.threads[0].messages).toEqual([failed]);
  });

  test('with another stored message left it is still the server\'s to drop', async () => {
    const list = dmList({ threads: [{ ...conv(9, 'Cy'), messages: [{ id: 40, text: 'hey' }, { id: 41, text: 'you up' }] }] });
    list.state.selected = 9;
    unsend(list, 40);
    await refresh(list);
    expect(listed(list)).toEqual([]);
  });
});

describe('the rest of the list is the server answer, as before', () => {
  test('a thread the server listed before and does not list now goes', async () => {
    const list = dmList({ threads: [{ ...conv(9, 'Cy'), messages: [{ id: 40, text: 'see you' }] }, { ...conv(5, 'Bo'), messages: [] }] });
    const read = list.load();
    list.reads[0].resolve({ conversations: [conv(5, 'Bo')] });
    await read;
    expect(listed(list)).toEqual([5]);
  });
});
