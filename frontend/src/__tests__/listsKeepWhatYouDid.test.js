/** Something changes while a list is being read: the answer on its way is from before, so the list is read again. */
import {
  getFlocks, createFlock, leaveFlock, setFlockStatus, joinFlockByInviteToken, markFlockRead,
  getDMConversations, getDMs, sendDM,
  getTrustedContacts, addTrustedContact, deleteTrustedContact,
  getBlockedUsers, blockUser,
  getFlockVotes, voteForVenue,
  getDmVenueVotes, getDmPinnedVenue, unpinDmVenue,
  getBillSplit, settleShare, getBudgetStatus, submitBudget,
  getVenuePromotions, createVenuePromotion, getVenueEvents, deleteVenueEvent, getVenueReviews, replyToReview,
  getVenueProfile, requestVenueVerification,
} from '../services/api';
import { connectSocket, disconnectSocket } from '../services/socket';

const fs = require('fs');
const path = require('path');

const mockLive = {};
jest.mock('socket.io-client', () => ({
  io: () => ({
    on: (event, fn) => { (mockLive[event] = mockLive[event] || []).push(fn); },
    off: () => {}, emit: () => {}, connect: () => {}, disconnect: () => {}, removeAllListeners: () => {},
  }),
}));

const jsonRes = (body) => ({
  ok: true,
  status: 200,
  headers: { get: (h) => (String(h).toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null) },
  json: async () => body,
  text: async () => JSON.stringify(body),
});
const flush = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };

// A read is answered as things stand when it goes out and lands when the test says; a change is made at once.
let held;
let world;
function serve(start, change = () => {}) {
  world = start;
  held = [];
  global.fetch = jest.fn((url, options = {}) => {
    if ((options.method || 'GET') === 'GET') {
      const answer = JSON.parse(JSON.stringify(world));
      return new Promise((resolve) => { held.push(() => resolve(jsonRes(answer))); });
    }
    world = change(world, options.body ? JSON.parse(options.body) : {}) || world;
    return Promise.resolve(jsonRes({}));
  });
}
const landAll = async () => { while (held.length) { held.shift()(); await flush(); } };
const readsSent = () => global.fetch.mock.calls.filter(([, o]) => !o || (o.method || 'GET') === 'GET').length;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('flockToken', 'tok');
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => true });
});

const plans = (...rows) => ({ flocks: rows });
const CHANGES = [
  ['a plan just made is in the list', plans({ id: 1 }), getFlocks,
    () => createFlock({ name: 'Friday' }), (w) => plans(...w.flocks, { id: 2 }), (d) => d.flocks.map((f) => f.id), [1, 2]],
  ['a plan just left is gone', plans({ id: 1 }, { id: 2 }), getFlocks,
    () => leaveFlock(2), (w) => plans(w.flocks[0]), (d) => d.flocks.map((f) => f.id), [1]],
  ['a plan just locked in is locked in', plans({ id: 1, status: 'planning' }), getFlocks,
    () => setFlockStatus(1, 'confirmed'), () => plans({ id: 1, status: 'confirmed' }), (d) => d.flocks[0].status, 'confirmed'],
  ['a plan joined from its link is in the list', plans(), getFlocks,
    () => joinFlockByInviteToken('abcdefgh'), () => plans({ id: 4 }), (d) => d.flocks.map((f) => f.id), [4]],
  ['a plan just read has no unread count', plans({ id: 1, unread_count: 3 }), getFlocks,
    () => markFlockRead(1, 90), () => plans({ id: 1, unread_count: 0 }), (d) => d.flocks[0].unread_count, 0],
  ['a chat just sent to shows that message', { conversations: [{ userId: 7, lastMessage: 'hi' }] }, getDMConversations,
    () => sendDM(7, 'on my way'), () => ({ conversations: [{ userId: 7, lastMessage: 'on my way' }] }), (d) => d.conversations[0].lastMessage, 'on my way'],
  ['a trusted contact just added is in the list', { contacts: [] }, getTrustedContacts,
    () => addTrustedContact({ name: 'Ana' }), () => ({ contacts: [{ id: 1 }] }), (d) => d.contacts.length, 1],
  ['a trusted contact just removed is gone', { contacts: [{ id: 1 }, { id: 2 }] }, getTrustedContacts,
    () => deleteTrustedContact(1), () => ({ contacts: [{ id: 2 }] }), (d) => d.contacts.map((c) => c.id), [2]],
  ['somebody just blocked is in the list', { blocked: [] }, getBlockedUsers,
    () => blockUser(9), () => ({ blocked: [{ user_id: 9 }] }), (d) => d.blocked.length, 1],
  ['a vote just cast is in the tally', { votes: [] }, () => getFlockVotes(3),
    () => voteForVenue(3, 'Copper Finch'), () => ({ votes: [{ venue_name: 'Copper Finch' }] }), (d) => d.votes.length, 1],
  ['a place just unpinned in a chat is gone', { venue: { venue_name: 'Copper Finch' } }, () => getDmPinnedVenue(7),
    () => unpinDmVenue(7), () => ({ venue: null }), (d) => d.venue, null],
  ['a share just paid is paid', { bill: { settledCount: 0 } }, () => getBillSplit(3),
    () => settleShare(3), () => ({ bill: { settledCount: 1 } }), (d) => d.bill.settledCount, 1],
  ['a budget just answered is answered', { userSubmitted: false }, () => getBudgetStatus(3),
    () => submitBudget(3, { amount: 20 }), () => ({ userSubmitted: true }), (d) => d.userSubmitted, true],
  ['a deal just posted is in the list', { promotions: [] }, getVenuePromotions,
    () => createVenuePromotion({ title: 'Wings' }), () => ({ promotions: [{ id: 1 }] }), (d) => d.promotions.length, 1],
  ['a venue event just removed is gone', { events: [{ id: 1 }] }, getVenueEvents,
    () => deleteVenueEvent(1), () => ({ events: [] }), (d) => d.events.length, 0],
  ['a review just answered shows the reply', { reviews: [{ id: 1, reply: null }] }, () => getVenueReviews(),
    () => replyToReview(1, 'Thanks'), () => ({ reviews: [{ id: 1, reply: 'Thanks' }] }), (d) => d.reviews[0].reply, 'Thanks'],
  ['a venue verified on the spot reads as verified', { verification_status: 'pending' }, getVenueProfile,
    () => requestVenueVerification(), () => ({ verification_status: 'verified' }), (d) => d.verification_status, 'verified'],
  ['a venue verified on the spot has its events read as showing', { events: [{ id: 1, public_status: 'unverified' }] }, getVenueEvents,
    () => requestVenueVerification(), () => ({ events: [{ id: 1, public_status: 'shown' }] }), (d) => d.events[0].public_status, 'shown'],
  ['a venue verified on the spot has its reviews read again', { reviews: [{ id: 1 }], verified: false }, () => getVenueReviews(),
    () => requestVenueVerification(), () => ({ reviews: [{ id: 1 }], verified: true }), (d) => d.verified, true],
];

test.each(CHANGES)('%s', async (_name, start, read, write, change, look, expected) => {
  serve(start, change);
  const list = read();
  await flush();
  await write();
  await landAll();
  expect(look(await list)).toEqual(expected);
  expect(readsSent()).toBe(2);
});

test('a chat opened while the list loads comes back read', async () => {
  serve({ conversations: [{ userId: 7, unread: 2 }], messages: [] });
  const list = getDMConversations();
  await flush();
  const thread = getDMs(7);
  await flush();
  world = { conversations: [{ userId: 7, unread: 0 }] };
  held.splice(1, 1)[0]();
  await thread;
  await landAll();
  expect((await list).conversations[0].unread).toBe(0);
});

test('a change whose answer was lost counts, since it may have been made', async () => {
  serve(plans({ id: 1 }));
  const answered = global.fetch;
  global.fetch = jest.fn((url, options = {}) => {
    if (options.method !== 'POST') return answered(url, options);
    world = plans();
    return Promise.reject(new TypeError('Failed to fetch'));
  });
  const list = getFlocks();
  await flush();
  await expect(leaveFlock(1)).rejects.toBeTruthy();
  await landAll();
  expect((await list).flocks).toEqual([]);
});

test('nothing changed, or something else did: one read', async () => {
  serve(plans({ id: 1 }));
  const list = getFlocks();
  await flush();
  await addTrustedContact({ name: 'Ana' });
  await landAll();
  await list;
  expect(readsSent()).toBe(1);

  serve({ votes: [] });
  const tally = getFlockVotes(3);
  await flush();
  await voteForVenue(4, 'Elsewhere');
  await landAll();
  await tally;
  expect(readsSent()).toBe(1);
});

test('a list that keeps changing is read three times and then shown', async () => {
  serve(plans({ id: 1 }));
  const list = getFlocks();
  for (let i = 0; i < 3; i += 1) {
    await flush();
    await markFlockRead(1, i + 1);
    held.shift()();
  }
  await list;
  expect(readsSent()).toBe(3);
  expect(held).toEqual([]);
});

describe('live news', () => {
  beforeEach(() => { connectSocket(); });
  afterEach(() => { disconnectSocket(); Object.keys(mockLive).forEach((event) => { delete mockLive[event]; }); });
  const hear = (event, data) => mockLive[event].forEach((fn) => fn(data));

  test.each([
    ['flock_deleted', getFlocks], ['flock_updated', getFlocks], ['flock_invite_received', getFlocks], ['new_message', getFlocks],
    ['guest_rsvp', getFlocks], ['bill_created', getFlocks],
    ['new_dm', getDMConversations], ['dm_message_unsent', getDMConversations],
    ['new_vote', () => getFlockVotes(3)], ['share_settled', () => getBillSplit(3)], ['budget_updated', () => getBudgetStatus(3)],
    ['dm_new_vote', () => getDmVenueVotes(7)], ['dm_venue_pinned', () => getDmPinnedVenue(7)],
  ])('%s while the list is read: read again', async (event, read) => {
    serve({});
    const list = read();
    await flush();
    hear(event, { flockId: 3, withUserId: 7 });
    await landAll();
    await list;
    expect(readsSent()).toBe(2);
  });

  test('typing is not news, and neither is a vote on another plan', async () => {
    serve({});
    const tally = getFlockVotes(3);
    await flush();
    (mockLive.user_typing || []).forEach((fn) => fn({ flockId: 3 }));
    hear('new_vote', { flockId: 4 });
    await landAll();
    await tally;
    expect(readsSent()).toBe(1);
  });
});

describe('a list that lands during the wait, before the server has the change', () => {
  const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');
  // `const <name> = useCallback(...)` from App.js, up to its dependency array, run with stand-ins.
  function lift(name, scope) {
    const from = APP.indexOf(`  const ${name} = useCallback(`);
    const end = APP.indexOf('\n  }, [', from);
    expect(from).toBeGreaterThan(-1);
    const src = `${APP.slice(from, end)}\n  });\nreturn ${name};`;
    const all = { useCallback: (fn) => fn, ...scope };
    return new Function(...Object.keys(all), src)(...Object.values(all));
  }

  test.each([
    ['confirmFlockPlan', 'confirmed'],
    ['markFlockCompleted', 'completed'],
  ])('%s: the plan ends up %s', async (name, status) => {
    let flocks = [{ id: 1, status: 'voting', members: [] }];
    const setFlocks = (next) => { flocks = next(flocks); };
    let answer;
    const act = lift(name, {
      flocksRef: { get current() { return flocks; }, set current(v) { /* the screen's own copy */ } },
      setFlocks,
      hapticLocked: () => {}, hapticRefused: () => {}, showToast: () => {}, userMessage: (e, line) => line,
      saidToOthers: (lead) => lead,
      setFlockStatus: () => new Promise((resolve) => { answer = resolve; }),
      openAttendanceSheet: () => true,
      getFlock: () => Promise.resolve({ members: [] }),
    });
    const done = act(1);
    expect(flocks[0].status).toBe(status);
    flocks = [{ id: 1, status: 'voting', members: [] }];
    answer({});
    await done;
    expect(flocks[0].status).toBe(status);
  });

  // Two reads of the plan list at once, each answered when the test says.
  function twoReads() {
    const seen = { plans: null, error: '' };
    const answers = [];
    const load = lift('loadFlocks', {
      flocksReadRef: { current: { sent: 0, landed: 0 } }, flocksRef: { current: [] },
      setFlocksLoading: () => {}, setFlocksError: (line) => { seen.error = line; },
      redeemPendingInvite: () => Promise.resolve(null), takeBootRead: () => null,
      getFlocks: () => new Promise((resolve, reject) => { answers.push({ resolve, reject }); }),
      setFlocks: (next) => { seen.plans = next(seen.plans || []).map((f) => f.name); },
      setPendingFlockInvites: () => {}, setDeclinedFlockInvites: () => {},
      formatEventTime: () => '', resolveVenuePhoto: () => null, prefetchUnreadRef: { current: null },
      userMessage: (e, line) => line,
    });
    const named = (name) => ({ flocks: [{ id: 1, name, member_status: 'accepted', status: 'planning' }] });
    return { seen, answers, named, reads: [load(), load()] };
  }

  test('two reads of the plan list: the one sent first lands last and draws nothing', async () => {
    const { seen, answers, named, reads } = twoReads();
    await flush();
    answers[1].resolve(named('now'));
    await reads[1];
    answers[0].resolve(named('before'));
    await reads[0];
    expect(seen.plans).toEqual(['now']);
  });

  test('two reads of the plan list: the one that failed leaves no error over the one that came', async () => {
    const first = twoReads();
    await flush();
    first.answers[0].reject(new Error('lost'));
    await first.reads[0];
    expect(first.seen.error).not.toBe('');
    first.answers[1].resolve(first.named('now'));
    await first.reads[1];
    expect(first.seen).toEqual({ plans: ['now'], error: '' });

    const last = twoReads();
    await flush();
    last.answers[1].resolve(last.named('now'));
    await last.reads[1];
    last.answers[0].reject(new Error('lost'));
    await last.reads[0];
    expect(last.seen).toEqual({ plans: ['now'], error: '' });
  });

  test('a plan made while the list was being read stays, and one gone from the server goes', async () => {
    let flocks = [{ id: 1, name: 'Friday' }, { id: 2, name: 'Called off' }];
    let answer;
    const load = lift('loadFlocks', {
      flocksReadRef: { current: { sent: 0, landed: 0 } }, flocksRef: { get current() { return flocks; } },
      setFlocksLoading: () => {}, setFlocksError: () => {},
      redeemPendingInvite: () => Promise.resolve(null), takeBootRead: () => null,
      getFlocks: () => new Promise((resolve) => { answer = resolve; }),
      setFlocks: (next) => { flocks = next(flocks); },
      setPendingFlockInvites: () => {}, setDeclinedFlockInvites: () => {},
      formatEventTime: () => '', resolveVenuePhoto: () => null, prefetchUnreadRef: { current: null },
      userMessage: (e, line) => line,
    });
    const list = { flocks: [{ id: 1, name: 'Friday', member_status: 'accepted', status: 'planning' }] };
    const first = load();
    await flush();
    flocks = [...flocks, { id: 3, name: 'Just made' }];
    answer(list);
    await first;
    expect(flocks.map((f) => f.name)).toEqual(['Friday', 'Just made']);

    // The next read went out knowing the plan, so its answer settles it.
    const second = load();
    await flush();
    answer(list);
    await second;
    expect(flocks.map((f) => f.name)).toEqual(['Friday']);
  });

  test('a tally read during a vote leaves the tiles to the vote', async () => {
    let flocks = [{ id: 1, votes: [{ venue: 'Copper Finch', voters: ['You'] }] }];
    const line = { open: 1, base: [] };
    const voteWritesRef = { current: new Map([[1, line]]) };
    const load = lift('loadFlockVotes', {
      setVotesLoadingFor: () => {}, setVotesError: () => {}, votesLoadedRef: { current: new Set() }, userMessage: (e, l) => l,
      getFlockVotes: () => Promise.resolve({ votes: ['the tally before this vote'] }),
      normalizeVotes: (rows) => rows, meRef: { current: { id: 5 } }, voteWritesRef,
      setFlocks: (next) => { flocks = next(flocks); },
    });
    await load(1);
    expect(flocks[0].votes).toEqual([{ venue: 'Copper Finch', voters: ['You'] }]);
    // What a refused vote goes back to.
    expect(line.base).toEqual(['the tally before this vote']);
    line.open = 0;
    await load(1);
    expect(flocks[0].votes).toEqual(['the tally before this vote']);
  });
});
