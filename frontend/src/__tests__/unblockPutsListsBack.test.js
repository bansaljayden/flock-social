/** Maya blocks Casey from their thread, then unblocks them from Blocked accounts. */

const fs = require('fs');
const path = require('path');
const React = require('react');
const { render, screen, cleanup, within } = require('@testing-library/react');

const ChatListScreen = require('../screens/ChatListScreen').default;
const { foldWaiting } = require('../lib/firstMessage');
const { askedMemberIds, notGoingPeople } = require('../lib/planAsked');
const { readUntilQuiet } = require('../lib/readUntilQuiet');
const { localeTime } = require('../lib/localeFormat');
const { extractDeclaration, liftCallback } = require('./helpers/liftSource.cjs');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8').replace(/\r\n/g, '\n');
const APP = read('App.js');

function between(from, to) {
  const start = APP.indexOf(from);
  const end = APP.indexOf(to, start + from.length);
  if (start === -1 || end === -1) throw new Error(`moved in App.js: ${start === -1 ? from : to}`);
  return APP.slice(start, end);
}

/** The function a subscription is handed: the source inside the parenthesis `opener` ends with. */
function listener(opener) {
  const from = APP.indexOf(opener);
  if (from === -1) throw new Error(`no \`${opener}\` in App.js`);
  const start = from + opener.length;
  let depth = 1;
  let i = start;
  while (i < APP.length) {
    const ch = APP[i];
    const next = APP[i + 1];
    if (ch === '/' && next === '/') { i = APP.indexOf('\n', i); continue; }
    if (ch === '/' && next === '*') { i = APP.indexOf('*/', i + 2) + 2; continue; }
    if (ch === "'" || ch === '"' || ch === '`') {
      i += 1;
      while (APP[i] !== ch) i += APP[i] === '\\' ? 2 : 1;
      i += 1;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') {
      depth -= 1;
      if (depth === 0) return APP.slice(start, i);
    }
    i += 1;
  }
  throw new Error(`unterminated listener after ${opener}`);
}

const HELPERS = [
  'retractedSince', 'noteRetraction', 'saidByAny', 'withoutBlockedQuote', 'sameSend', 'SERVER_ID_MAX',
  'isServerId', 'echoMatches', 'orderByServerId', 'messagePreview', 'guestRsvpId',
];
const H = new Function(`${HELPERS.map((n) => extractDeclaration(APP, n)).join('\n')}\nreturn { ${HELPERS.join(', ')} };`)();

// The app's own code for this story, in one scope as FlockAppInner holds it.
const STORY = [
  liftCallback(APP, 'loadFlocks'),
  liftCallback(APP, 'readRoster'),
  liftCallback(APP, 'refreshFlockRoster'),
  liftCallback(APP, 'loadDmConversations'),
  // Blocked accounts: its list and the unblock.
  between('  const loadBlockedUsers = useCallback(', '  const onUserUpdated = useCallback('),
  liftCallback(APP, 'handleUserBlocked'),
  `const heard = {
    new_dm: ${listener('const unsub = onNewDm(')},
    blocked_by: ${listener('return onBlockedBy(')},
    unblocked_by: ${listener('return onUnblockedBy(')},
  };`,
  'return { loadFlocks, refreshFlockRoster, loadDmConversations, loadBlockedUsers, handleUnblock, handleUserBlocked, heard };',
].join('\n');

// State this story does not watch, and reads it does not follow.
const QUIET = [
  'setUnblockingId', 'setUnblockTarget', 'setBlockedLoading', 'setBlockedError', 'setDmsLoading', 'setDmsError',
  'setFlocksLoading', 'setFlocksError', 'setPendingFlockInvites', 'setDeclinedFlockInvites', 'setVerifyPrompt',
  'setVerifyNote', 'openJoinedFlock', 'setFlockReplyingTo', 'setFriendsPulses', 'refreshFriendsPulses',
  'setPendingRequests', 'setOutgoingRequests', 'setAddFriendsResults', 'setFriendSuggestions', 'setConnectResults',
  'setDecliningRequests', 'setContactsUsers', 'forgetContactsMatch', 'setPhoneLookupUsers', 'setFriendStatuses',
  'setFlockMemberLocations', 'setDmMemberLocation', 'setDmNotConnected', 'setDmSharingLocation', 'setDmBlocked',
  'loadFlockMessages', 'loadDmMessages',
];

const MAYA = { id: 1, name: 'Maya Brooks', photo: 'https://img.test/maya.jpg' };
const CASEY = { id: 2, name: 'Casey Crawler', photo: 'https://img.test/casey.jpg' };
const PEOPLE = { [MAYA.id]: MAYA, [CASEY.id]: CASEY };
const PLAN = 7;
const AT = '2026-05-01T19:00:00Z';

const settle = async () => { for (let n = 0; n < 5; n += 1) await new Promise((done) => setTimeout(done, 0)); };

/* The server's answers. A block either way takes their thread off GET /api/dm and their face off
   GET /api/flocks/:id while both plan reads go on counting them; both sides hear of it and its end. */
function server() {
  const blocks = new Set();
  const cut = (a, b) => blocks.has(`${a}>${b}`) || blocks.has(`${b}>${a}`);
  const messages = [{ id: 40, sender_id: CASEY.id, receiver_id: MAYA.id, message_text: 'Okay, I will probably come.', created_at: AT, read: true }];
  const phones = [];
  const tell = (to, event, data) => phones.filter((p) => p.id === to).forEach((p) => p.hear(event, data));
  const tellBoth = (event, by, whom) => { tell(whom, event, { userId: by }); tell(by, event, { userId: whom }); };
  const srv = {
    reads: 0,
    // The news of an unblock reaches the phone before the answer to its own request does.
    newsFirst: false,
    refusing: false,
    answer: () => {},
    connect: (id, hear) => phones.push({ id, hear }),
    conversations(me) {
      srv.reads += 1;
      const mine = messages.filter((m) => m.sender_id === me || m.receiver_id === me);
      const others = [...new Set(mine.map((m) => (m.sender_id === me ? m.receiver_id : m.sender_id)))];
      return Promise.resolve({
        conversations: others.filter((id) => !cut(me, id)).map((id) => {
          const thread = mine.filter((m) => m.sender_id === id || m.receiver_id === id);
          const last = thread[thread.length - 1];
          return {
            userId: id,
            name: PEOPLE[id].name,
            image: PEOPLE[id].photo,
            lastMessage: last.message_text,
            lastMessageTime: last.created_at,
            lastMessageIsYou: last.sender_id === me,
            unread: thread.filter((m) => m.receiver_id === me && !m.read).length,
          };
        }),
        waiting: [],
      });
    },
    plans() {
      srv.reads += 1;
      return Promise.resolve({ flocks: [{ id: PLAN, name: 'Friday pizza', member_status: 'accepted', status: 'confirmed', member_count: '2', going_count: 2 }] });
    },
    plan(me) {
      srv.reads += 1;
      const members = [CASEY, MAYA].filter((p) => !cut(me, p.id))
        .map((p) => ({ id: p.id, name: p.name, profile_image_url: p.photo, status: 'accepted' }));
      return Promise.resolve({ flock: { id: PLAN, member_count: 2 }, members, guests: [], momentum: { accepted: 2 }, reconfirm: null });
    },
    blocked: (me) => Promise.resolve({
      blocked: [CASEY, MAYA].filter((p) => blocks.has(`${me}>${p.id}`)).map((p) => ({ user_id: p.id, name: p.name, profile_image_url: p.photo })),
    }),
    block(by, whom) {
      blocks.add(`${by}>${whom}`);
      tellBoth('blocked_by', by, whom);
      return Promise.resolve({ message: 'User blocked' });
    },
    unblock(by, whom) {
      if (srv.refusing) return Promise.reject(Object.assign(new Error('Failed to unblock user'), { status: 500 }));
      if (!blocks.delete(`${by}>${whom}`)) return Promise.reject(Object.assign(new Error('Not blocked'), { status: 404 }));
      const answer = { message: 'User unblocked' };
      if (!srv.newsFirst) {
        setTimeout(() => tellBoth('unblocked_by', by, whom), 0);
        return Promise.resolve(answer);
      }
      tellBoth('unblocked_by', by, whom);
      return new Promise((resolve) => { srv.answer = () => resolve(answer); });
    },
    // Lifted from another of the blocker's devices while this phone heard nothing.
    unblockUnheard: (by, whom) => blocks.delete(`${by}>${whom}`),
    send(from, to, text) {
      const row = { id: 40 + messages.length, sender_id: from, receiver_id: to, message_text: text, message_type: 'text', created_at: AT };
      messages.push(row);
      const live = { ...row, sender_name: PEOPLE[from].name, sender_image: PEOPLE[from].photo, reactions: [] };
      tell(to, 'new_dm', live);
      tell(from, 'new_dm', { ...live, status: 'sent' });
    },
  };
  return srv;
}

/* One phone signed in as `me`: the two lists it holds, and the app's code run against them. */
function phone(me, srv, { live = true } = {}) {
  const state = { threads: [], flocks: [], blocked: [], deleted: [], selectedDmId: null, selectedFlockId: null, screen: 'main', toasts: [] };
  const set = (key) => (next) => { state[key] = typeof next === 'function' ? next(state[key]) : next; };
  const noop = () => {};
  const latest = (key) => ({ get current() { return state[key]; } });
  const refs = {
    blockedIdsRef: { current: new Set() },
    contactsBlockedRef: { current: new Set() },
    retractionsRef: { current: { seq: 0, log: [] } },
    loadDmConversationsRef: { current: null },
    dmListReadSeqRef: { current: 0 },
    flocksReadRef: { current: { sent: 0, landed: 0 } },
    rosterNewsRef: { current: {} },
    relationshipWrittenRef: { current: { now: 0, at: new Map() } },
    decliningRef: { current: new Map() },
    firstMessageCancelledRef: { current: new Map() },
    dmEchoRef: { current: new Map() },
    dmReadTimersRef: { current: {} },
    prefetchUnreadRef: { current: null },
    refusedInvitesRef: { current: new Set() },
    meRef: { current: me },
    dmOwnIdRef: { current: me.id },
    flocksRef: latest('flocks'),
    directMessagesRef: latest('threads'),
    deletedDmUserIdsRef: latest('deleted'),
    selectedDmIdRef: latest('selectedDmId'),
    catchUpTargetRef: { get current() { return { screen: state.screen, flockId: state.selectedFlockId, dmId: state.selectedDmId }; } },
  };
  // The render the next event finds: it closes over the thread and the plan as they stand.
  const app = () => {
    const scope = {
      useCallback: (fn) => fn,
      useEffect: noop,
      ...Object.fromEntries(QUIET.map((name) => [name, noop])),
      ...H,
      ...refs,
      foldWaiting,
      askedMemberIds,
      notGoingPeople,
      readUntilQuiet,
      localeTime,
      authUser: me,
      selectedDmId: state.selectedDmId,
      selectedFlockId: state.selectedFlockId,
      setDirectMessages: set('threads'),
      setFlocks: set('flocks'),
      setBlockedUsers: set('blocked'),
      setDeletedDmUserIds: set('deleted'),
      setSelectedDmId: set('selectedDmId'),
      setCurrentScreen: set('screen'),
      showToast: (...said) => { state.toasts.push(said); },
      userMessage: (err, fallback) => fallback,
      takeBootRead: () => null,
      redeemPendingInvite: () => Promise.resolve(null),
      getFlocks: () => srv.plans(me.id),
      getFlock: () => srv.plan(me.id),
      getDMConversations: () => srv.conversations(me.id),
      getBlockedUsers: () => srv.blocked(me.id),
      unblockUser: (id) => srv.unblock(me.id, id),
      markDmRead: () => Promise.resolve(),
      formatEventTime: () => '',
      resolveVenuePhoto: () => null,
      withoutPersonPin: (pins) => pins,
    };
    const lifted = new Function(...Object.keys(scope), STORY)(...Object.values(scope));
    refs.loadDmConversationsRef.current = lifted.loadDmConversations;
    return lifted;
  };
  if (live) srv.connect(me.id, (event, data) => app().heard[event](data));
  return {
    state,
    async signIn() {
      const now = app();
      now.loadBlockedUsers();
      now.loadFlocks();
      now.loadDmConversations();
      await settle();
    },
    // Into the plan's chat and back to Messages: it stays the selected plan.
    async openPlanAndLeave() {
      state.selectedFlockId = PLAN;
      state.screen = 'chatDetail';
      app().refreshFlockRoster(PLAN);
      await settle();
      state.screen = 'main';
    },
    // Report or block, from their thread (components/ModerationSheet.js).
    async blockFromThread(id) {
      state.selectedDmId = id;
      state.screen = 'dmDetail';
      await srv.block(me.id, id);
      app().handleUserBlocked(id);
      await settle();
    },
    // The row's Unblock on Blocked accounts; the server answers when it is asked to.
    async unblock(id) {
      const done = app().handleUnblock(state.blocked.find((b) => b.user_id === id));
      await settle();
      srv.answer();
      await done;
      await settle();
    },
    async readLists() {
      const now = app();
      now.loadFlocks();
      now.loadDmConversations();
      await settle();
    },
  };
}

// What the Messages list draws from: each thread's face and last words, each plan's headcount.
const rows = (p) => ({
  threads: p.state.threads.map((d) => ({ with: d.name, picture: d.image, says: d.lastMessage, unread: d.unread })),
  plans: p.state.flocks.map((f) => ({ plan: f.name, going: f.memberCount })),
});

async function freshSignIn(srv, who) {
  const other = phone(who, srv, { live: false });
  await other.signIn();
  return rows(other);
}

// Both signed in with the plan last opened, then Maya blocks Casey.
async function blocked({ newsFirst = false } = {}) {
  const srv = server();
  srv.newsFirst = newsFirst;
  const maya = phone(MAYA, srv);
  const casey = phone(CASEY, srv);
  for (const p of [maya, casey]) {
    await p.signIn();
    await p.openPlanAndLeave();
  }
  await maya.blockFromThread(CASEY.id);
  return { srv, maya, casey };
}

const SCREEN = read('screens', 'ChatListScreen.js');
const SCREEN_OPENS = SCREEN.indexOf('export default function ChatListScreen({');
const SCREEN_PROPS = SCREEN.slice(SCREEN_OPENS, SCREEN.indexOf('}) {', SCREEN_OPENS))
  .split('\n').slice(1)
  .map((line) => line.replace(/\/\/.*$/, '').replace(/=.*$/, '').replace(',', '').trim())
  .filter(Boolean);

function drawMessages(p) {
  const props = Object.fromEntries(SCREEN_PROPS.map((name) => [name, () => null]));
  return render(React.createElement(ChatListScreen, {
    ...props,
    messagePreview: H.messagePreview,
    conversationStamp: () => '',
    getRelativeTime: () => '',
    flockTileInitial: (name) => name[0],
    flockTileSwatch: () => ({ bg: '#1e293b', fg: '#f1ede0' }),
    chatListSearchRef: { current: null },
    feedScroll: { chat: { ref: { current: null }, onScroll: () => {} } },
    chatSearch: '',
    colors: {},
    styles: {},
    acceptingInviteId: null,
    highlightedInviteId: null,
    declinedFlockInvites: [],
    pendingFlockInvites: [],
    pinnedFlockIds: [],
    flockOrder: [],
    dockedRowHeight: 0,
    editingFlockList: false,
    showChatSearch: false,
    dmsError: '',
    dmsLoading: false,
    flocksError: '',
    flocksLoading: false,
    directMessages: p.state.threads,
    flocks: p.state.flocks,
  }));
}

afterEach(cleanup);
afterAll(() => localStorage.clear());

test('the block takes their thread off Messages and them off the plan it re-read', async () => {
  const { maya, casey } = await blocked();
  for (const p of [maya, casey]) expect(rows(p)).toEqual({ threads: [], plans: [{ plan: 'Friday pizza', going: 1 }] });
});

describe.each([
  ['the answer to the unblock first, then the news of it', false],
  ['the news of the unblock first, and the answer late', true],
])('unblocked, with %s', (_order, newsFirst) => {
  test('Messages and the plan are what a fresh sign-in shows', async () => {
    const { srv, maya } = await blocked({ newsFirst });
    await maya.unblock(CASEY.id);
    expect(maya.state.toasts).toEqual([['Casey Crawler can contact you again']]);
    expect(maya.state.blocked).toEqual([]);
    expect(rows(maya)).toEqual({
      threads: [{ with: 'Casey Crawler', picture: CASEY.photo, says: 'Okay, I will probably come.', unread: 0 }],
      plans: [{ plan: 'Friday pizza', going: 2 }],
    });
    expect(rows(maya)).toEqual(await freshSignIn(srv, MAYA));
  });

  test('their next message lands on their row, under their picture', async () => {
    const { srv, maya } = await blocked({ newsFirst });
    await maya.unblock(CASEY.id);
    srv.send(CASEY.id, MAYA.id, 'Back again after the unblock');
    await settle();
    expect(rows(maya)).toEqual(await freshSignIn(srv, MAYA));

    drawMessages(maya);
    const thread = screen.getByRole('button', { name: /Casey Crawler/ });
    expect(within(thread).getByText('Back again after the unblock')).toBeInTheDocument();
    expect(thread.querySelector('img')).toHaveAttribute('src', CASEY.photo);
    expect(within(screen.getByRole('button', { name: /Friday pizza/ })).getByText('2')).toBeInTheDocument();
  });

  test('the plan still counts them after the lists are read again', async () => {
    const { srv, maya } = await blocked({ newsFirst });
    await maya.unblock(CASEY.id);
    await maya.readLists();
    expect(rows(maya).plans).toEqual([{ plan: 'Friday pizza', going: 2 }]);
    expect(rows(maya)).toEqual(await freshSignIn(srv, MAYA));
  });

  test('the phone of the person who was blocked shows the same', async () => {
    const { srv, maya, casey } = await blocked({ newsFirst });
    await maya.unblock(CASEY.id);
    expect(rows(casey)).toEqual({
      threads: [{ with: 'Maya Brooks', picture: MAYA.photo, says: 'Okay, I will probably come.', unread: 0 }],
      plans: [{ plan: 'Friday pizza', going: 2 }],
    });
    expect(rows(casey)).toEqual(await freshSignIn(srv, CASEY));
  });
});

test('an unblock another device already made puts both back too', async () => {
  const { srv, maya } = await blocked();
  srv.unblockUnheard(MAYA.id, CASEY.id);
  await maya.unblock(CASEY.id);
  expect(maya.state.toasts).toEqual([['Casey Crawler was already unblocked']]);
  expect(rows(maya)).toEqual(await freshSignIn(srv, MAYA));
  expect(rows(maya).threads.map((d) => d.with)).toEqual(['Casey Crawler']);
});

test('an unblock the server did not make reads nothing and leaves the block standing', async () => {
  const { srv, maya } = await blocked();
  srv.refusing = true;
  const reads = srv.reads;
  await maya.unblock(CASEY.id);
  expect(maya.state.toasts).toEqual([['Could not unblock. Try again.', 'error']]);
  expect(srv.reads).toBe(reads);
  expect(maya.state.blocked.map((b) => b.name)).toEqual(['Casey Crawler']);
  expect(rows(maya)).toEqual({ threads: [], plans: [{ plan: 'Friday pizza', going: 1 }] });
});
