const fs = require('fs');
const path = require('path');
const { askedMemberIds, askedCount, notGoingPeople, othersOnPlan, withMoreAsked } = require('../lib/planAsked');
const { readUntilQuiet, spacedReads } = require('../lib/readUntilQuiet');

const app = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8');

// What GET /api/flocks/:id sends for one plan: Ava hosts, Jo and Sam said yes,
// Priya has not answered, Leo said no.
const SERVER_MEMBERS = [
  { id: 9, name: 'Ava Stone', status: 'accepted' },
  { id: 11, name: 'Jo Park', status: 'accepted' },
  { id: 12, name: 'Sam Lee', status: 'accepted' },
  { id: 13, name: 'Priya Shah', status: 'invited' },
  { id: 14, name: 'Leo Martin', status: 'declined' },
];
const NO_BLOCKS = new Set();

// The two shapes App.js leaves on the flock for that one answer.
const detailShape = (blocked = NO_BLOCKS, guests = []) => ({
  members: SERVER_MEMBERS.filter((m) => !blocked.has(String(m.id))),
  guests,
  askedIds: askedMemberIds(SERVER_MEMBERS, blocked),
});
const refreshShape = (blocked = NO_BLOCKS, guests = []) => ({
  members: SERVER_MEMBERS.filter((m) => m.status === 'accepted' && !blocked.has(String(m.id))),
  guests,
  askedIds: askedMemberIds(SERVER_MEMBERS, blocked),
});

describe('the count', () => {
  test('is the same for both loaders\' shapes of one answer', () => {
    expect(askedCount(detailShape())).toBe(5);
    expect(askedCount(refreshShape())).toBe(5);
  });

  test('counts every guest, in or out, in both shapes', () => {
    const guests = [
      { id: 'guest:1', guestId: 1, name: 'Casey', status: 'accepted', isGuest: true },
      { id: 'guest:2', guestId: 2, name: 'Riley', status: 'declined', isGuest: true },
    ];
    expect(askedCount(detailShape(NO_BLOCKS, guests))).toBe(7);
    expect(askedCount(refreshShape(NO_BLOCKS, guests))).toBe(7);
  });

  test('leaves out a member this reader has blocked, in both shapes', () => {
    const blocked = new Set(['13']);
    expect(askedMemberIds(SERVER_MEMBERS, blocked)).toEqual(['9', '11', '12', '14']);
    expect(askedCount(detailShape(blocked))).toBe(4);
    expect(askedCount(refreshShape(blocked))).toBe(4);
  });

  test('counts a member who accepts live once, and a newcomer by link as one more', () => {
    // The accept event appends the joiner to flock.members when the array
    // does not already hold them (App.js onFlockInviteResponded).
    const priyaJoins = (f) => ({ ...f, members: [...f.members, { id: 13, name: 'Priya Shah', status: 'accepted' }] });
    expect(askedCount(priyaJoins(refreshShape()))).toBe(5);
    const newcomer = (f) => ({ ...f, members: [...f.members, { id: 30, name: 'Cal Ortiz', status: 'accepted' }] });
    expect(askedCount(newcomer(refreshShape()))).toBe(6);
    expect(askedCount(newcomer(detailShape()))).toBe(6);
  });

  test('a flock neither loader has read counts the roster it has', () => {
    expect(askedCount({ members: SERVER_MEMBERS, guests: [{ id: 'guest:1' }] })).toBe(6);
    expect(askedCount({ members: ['Ava', 'Jo'] })).toBe(2);
    expect(askedCount(null)).toBe(0);
  });
});

// The accept event, lifted from App.js and run against a plan as the plan
// screen's loader leaves it: Priya's row is already there, as 'invited'.
describe('a member who accepts live, on the plan screen', () => {
  const start = app.indexOf('    const unsubResponse = onFlockInviteResponded((data) => {');
  const end = app.indexOf('    return () => { unsubInvite(); unsubResponse(); };', start);
  const src = app.slice(start, end);

  const accept = (flocks, data) => {
    let state = flocks;
    let handler = null;
    const setFlocks = (next) => { state = typeof next === 'function' ? next(state) : next; };
    new Function('onFlockInviteResponded', 'setFlocks', `${src}\nreturn unsubResponse;`)(
      (fn) => { handler = fn; return () => {}; }, setFlocks,
    );
    handler(data);
    return state;
  };

  test('turns their invited row accepted, so their face and the count come up', () => {
    const plan = { id: 41, ...detailShape(), memberCount: 3 };
    const [after] = accept([plan], { flockId: 41, userId: 13, userName: 'Priya Shah', action: 'accepted' });
    expect(after.members.find((m) => m.id === 13).status).toBe('accepted');
    expect(after.members.filter((m) => m.status === 'accepted')).toHaveLength(4);
    expect(after.members).toHaveLength(5);
    expect(askedCount(after)).toBe(5);
    expect(after.memberCount).toBe(4);
  });

  test('appends them where the chat\'s loader left the accepted only', () => {
    const plan = { id: 41, ...refreshShape(), memberCount: 3 };
    const [after] = accept([plan], { flockId: 41, userId: 13, userName: 'Priya Shah', action: 'accepted' });
    expect(after.members.map((m) => m.id)).toEqual([9, 11, 12, 13]);
    expect(askedCount(after)).toBe(5);
  });

  test('takes their face off the people still asked, in both loaders\' shapes', () => {
    for (const shape of [detailShape(), refreshShape()]) {
      const plan = { id: 41, ...shape, notGoing: notGoingPeople(SERVER_MEMBERS, NO_BLOCKS), memberCount: 3 };
      const [after] = accept([plan], { flockId: 41, userId: 13, userName: 'Priya Shah', action: 'accepted' });
      expect(after.notGoing.map((p) => p.id)).toEqual([14]);
      const going = after.members.filter((m) => m.status === 'accepted').map((m) => m.id);
      const faces = [...going, ...after.notGoing.map((p) => p.id)];
      expect(faces).toEqual([...new Set(faces)]);
      expect(faces).toHaveLength(askedCount(after));
    }
  });

  test('a no changes the word under their face and nothing else', () => {
    for (const shape of [detailShape(), refreshShape()]) {
      const plan = { id: 41, ...shape, notGoing: notGoingPeople(SERVER_MEMBERS, NO_BLOCKS), memberCount: 3 };
      const [after] = accept([plan], { flockId: 41, userId: 13, userName: 'Priya Shah', action: 'declined' });
      expect(after.notGoing).toEqual([
        { id: 13, name: 'Priya Shah', image: null, status: 'declined' },
        { id: 14, name: 'Leo Martin', image: null, status: 'declined' },
      ]);
      expect(after.members.filter((m) => m.status === 'accepted').map((m) => m.id)).toEqual([9, 11, 12]);
      expect(after.members.filter((m) => m.status === 'invited')).toEqual([]);
      expect(after.memberCount).toBe(3);
      expect(askedCount(after)).toBe(5);
    }
  });

  test('an answer about another plan changes nothing here', () => {
    const plan = { id: 41, ...detailShape(), notGoing: notGoingPeople(SERVER_MEMBERS, NO_BLOCKS), memberCount: 3 };
    for (const action of ['accepted', 'declined']) {
      const [after] = accept([plan], { flockId: 42, userId: 13, userName: 'Priya Shah', action });
      expect(after).toBe(plan);
    }
  });
});

describe('news that repeats starts one read at once and one per gap after', () => {
  beforeEach(() => { jest.useFakeTimers(); jest.setSystemTime(new Date(2026, 11, 22, 12, 0, 0)); });
  afterEach(() => { jest.useRealTimers(); });

  test('the first is read at once, a burst inside the gap is one more read, at the end of the gap', () => {
    const reads = [];
    const ask = spacedReads((key) => reads.push(key), 5000);
    ask(41);
    expect(reads).toEqual([41]);
    for (let i = 0; i < 40; i += 1) { jest.advanceTimersByTime(100); ask(41); }
    expect(reads).toEqual([41]);
    jest.advanceTimersByTime(999);
    expect(reads).toEqual([41]);
    jest.advanceTimersByTime(1);
    expect(reads).toEqual([41, 41]);
    // Quiet since: nothing more is read.
    jest.advanceTimersByTime(60000);
    expect(reads).toEqual([41, 41]);
  });

  test('news that never stops is one read per gap', () => {
    const reads = [];
    const ask = spacedReads((key) => reads.push(key), 5000);
    for (let i = 0; i < 600; i += 1) { ask(41); jest.advanceTimersByTime(100); }
    // A minute of ten events a second: the first, then one each five seconds.
    expect(reads.length).toBe(13);
  });

  test('news after a quiet gap is read at once again', () => {
    const reads = [];
    const ask = spacedReads((key) => reads.push(key), 5000);
    ask(41);
    jest.advanceTimersByTime(5000);
    ask(41);
    expect(reads).toEqual([41, 41]);
  });

  test('each plan keeps its own gap', () => {
    const reads = [];
    const ask = spacedReads((key) => reads.push(key), 5000);
    ask(41);
    ask(42);
    ask(41);
    expect(reads).toEqual([41, 42]);
    jest.advanceTimersByTime(5000);
    expect(reads).toEqual([41, 42, 41]);
  });

  test('stopping drops the read still waiting, and a later ask starts again', () => {
    const reads = [];
    const ask = spacedReads((key) => reads.push(key), 5000);
    ask(41);
    ask(41);
    ask.stop();
    jest.advanceTimersByTime(60000);
    expect(reads).toEqual([41]);
    ask(41);
    expect(reads).toEqual([41, 41]);
  });
});

// The invite event, lifted from App.js: Jo asks two more while Ava looks at the plan.
describe('somebody else invites more people while the plan is open', () => {
  const start = app.indexOf('onFlockMembersInvited((data) => {');
  const src = `${app.slice(start, app.indexOf('\n    });', start))}\n})`;
  // The whole effect, from the line that makes its spaced reader to its dependency list.
  const effect = app.slice(app.lastIndexOf('useEffect(() => {', start), app.indexOf('}, []);', start));

  const invite = (flocks, data, blocked = NO_BLOCKS, reads = []) => {
    let state = flocks;
    let handler = null;
    const setFlocks = (next) => { state = typeof next === 'function' ? next(state) : next; };
    new Function('onFlockMembersInvited', 'setFlocks', 'withMoreAsked', 'blockedIdsRef', 'flocksRef', 'reread', src)(
      (fn) => { handler = fn; return () => {}; }, setFlocks, withMoreAsked, { current: blocked },
      { current: flocks }, (id) => reads.push(id),
    );
    handler(data);
    return state;
  };
  const event = { flockId: 41, invitedBy: { userId: 11, name: 'Jo Park' }, invitedUserIds: [20, 21] };

  test('the count goes up by the people asked, in both loaders\' shapes', () => {
    for (const shape of [detailShape(), refreshShape()]) {
      const [after] = invite([{ id: 41, ...shape }], event);
      expect(askedCount(after)).toBe(7);
      // Nobody new is going yet.
      expect(after.members).toBe(shape.members);
    }
  });

  test('a plan whose roster was read is read again for the new faces, and no other plan is', () => {
    const reads = [];
    invite([{ id: 41, ...detailShape() }], event, NO_BLOCKS, reads);
    expect(reads).toEqual([41]);
    invite([{ id: 41, name: 'Never opened' }], event, NO_BLOCKS, reads);
    invite([{ id: 42, ...detailShape() }], event, NO_BLOCKS, reads);
    expect(reads).toEqual([41]);
  });

  test('an event that names nobody reads nothing and counts nobody', () => {
    const plan = { id: 41, ...detailShape() };
    for (const invitedUserIds of [[], undefined, null, 'x']) {
      const reads = [];
      expect(invite([plan], { ...event, invitedUserIds }, NO_BLOCKS, reads)).toEqual([plan]);
      expect(reads).toEqual([]);
    }
  });

  test('the read the event starts is the spaced one, and leaving stops what is still waiting', () => {
    expect(effect).toMatch(/const reread = spacedReads\(\(flockId\) => refreshFlockRosterRef\.current\?\.\(flockId\), ROSTER_REREAD_GAP_MS\);/);
    expect(effect).toMatch(/return \(\) => \{ off\(\); reread\.stop\(\); \};/);
    expect(effect).not.toMatch(/refreshFlockRosterRef\.current\?\.\(data\.flockId\)/);
    expect(app).toMatch(/const ROSTER_REREAD_GAP_MS = 5000;/);
  });

  test('somebody asked again after saying no is one person, and a blocked one is nobody', () => {
    const plan = { id: 41, ...detailShape() };
    expect(askedCount(invite([plan], { ...event, invitedUserIds: [14, 20] })[0])).toBe(6);
    expect(askedCount(invite([plan], event, new Set(['21']))[0])).toBe(6);
  });

  test('other plans, and a plan whose people have not been read, are left as they are', () => {
    const other = { id: 42, ...detailShape() };
    const unread = { id: 41, memberCount: 3 };
    expect(invite([other, unread], event)).toEqual([other, unread]);
    expect(withMoreAsked(unread, [20], NO_BLOCKS)).toBe(unread);
    const plan = { id: 41, ...detailShape() };
    expect(withMoreAsked(plan, [14], NO_BLOCKS)).toBe(plan);
    expect(withMoreAsked(plan, undefined, NO_BLOCKS)).toBe(plan);
  });

  test('the app listens for the event the server sends, by its name', () => {
    const socket = fs.readFileSync(path.join(__dirname, '..', 'services', 'socket.js'), 'utf8');
    const route = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'backend', 'routes', 'flocks.js'), 'utf8');
    expect(socket).toMatch(/register\('flock_members_invited', callback\)/);
    expect(route).toMatch(/'flock_members_invited', \{[^}]*invitedBy:[^}]*\},\s*invitedUserIds: invited\.map\(i => i\.user_id\)/);
  });
});

// The plan read both loaders use, lifted from App.js, with its answers given by hand.
describe('somebody joins, leaves or is asked while the plan is being read', () => {
  const start = app.indexOf('  const rosterNewsRef = useRef({});');
  const src = app.slice(start, app.indexOf("  // One flock's roster, guests and momentum, refetched.", start));

  const plan = () => {
    const live = {};
    const answers = [];
    const on = (name) => (fn) => { live[name] = fn; return () => { delete live[name]; }; };
    const names = ['onFlockInviteResponded', 'onFlockMembersInvited', 'onFlockMemberLeft', 'onGuestRsvp', 'onFlockReconfirmed'];
    let stop;
    const deps = {
      useRef: (current) => ({ current }),
      useEffect: (run) => { stop = run(); },
      useCallback: (fn) => fn,
      getFlock: () => new Promise((done) => answers.push(done)),
      readUntilQuiet,
      ...Object.fromEntries(names.map((name) => [name, on(name)])),
    };
    const read = new Function(...Object.keys(deps), `${src}\nreturn readRoster;`)(...Object.values(deps));
    return { live, answers, names, read, stop: () => stop() };
  };
  const settle = () => new Promise((done) => setTimeout(done, 0));

  test('the read that may not hold it is not the one shown', async () => {
    for (const name of plan().names) {
      const { live, answers, read } = plan();
      const shown = read(41);
      live[name]({ flockId: 41 });
      answers[0]('before');
      await settle();
      expect(answers).toHaveLength(2);
      answers[1]('after');
      expect(await shown).toBe('after');
    }
  });

  test('news of another plan, or from before the read, changes nothing', async () => {
    const { live, answers, read } = plan();
    live.onFlockMemberLeft({ flockId: 41 });
    const shown = read(41);
    live.onFlockMemberLeft({ flockId: 42 });
    live.onFlockMemberLeft(undefined);
    answers[0]('only');
    expect(await shown).toBe('only');
    expect(answers).toHaveLength(1);
  });

  test('a plan where everybody answers at once is read three times, not for ever', async () => {
    const { live, answers, read } = plan();
    const shown = read(41);
    for (let i = 0; i < 3; i += 1) {
      live.onGuestRsvp({ flockId: 41 });
      answers[i](i);
      await settle();
    }
    expect(await shown).toBe(2);
    expect(answers).toHaveLength(3);
  });

  test('it stops listening with the screen, and every loader reads through it', () => {
    const { live, stop } = plan();
    stop();
    expect(live).toEqual({});
    expect(app.match(/readRoster\((flockId|selectedFlockId)\)/g)).toEqual(['readRoster(selectedFlockId)', 'readRoster(flockId)', 'readRoster(selectedFlockId)']);
  });
});

describe('who is told of a lock-in or a cancel', () => {
  const ME = { id: 9, name: 'Ava Stone', status: 'accepted' };
  test('the other accounts that said yes, from either roster the app keeps', () => {
    expect(othersOnPlan({ members: [ME, { id: 11, name: 'Jo Park', status: 'accepted' }] }, 9)).toBe(true);
    expect(othersOnPlan({ members: [], memberPreviews: [{ id: '9', name: 'Ava' }, { id: 11, name: 'Jo' }] }, 9)).toBe(true);
  });
  test('nobody, when the rest are only asked, said no or are guests with no account', () => {
    expect(othersOnPlan({ members: [ME] }, '9')).toBe(false);
    expect(othersOnPlan({ members: [ME, { id: 13, name: 'Priya Shah', status: 'invited' }, { id: 14, name: 'Leo Martin', status: 'declined' }], guests: [{ id: 'guest:1', name: 'Casey', status: 'accepted' }] }, 9)).toBe(false);
    expect(othersOnPlan(undefined, 9)).toBe(false);
  });
  test('a plan with nobody else on it is locked in, and told to nobody', () => {
    const open = 'const saidToOthers = useCallback((lead, flockId) => (';
    const from = app.indexOf(open) + open.length;
    const say = new Function('othersOnPlan', 'flocksRef', 'meRef', `return (lead, flockId) => (${app.slice(from, app.indexOf('), []);', from))});`);
    const run = (members) => say(othersOnPlan, { current: [{ id: 7, members }] }, { current: { id: 9 } })('Locked in.', 7);
    expect(run([ME])).toBe('Locked in.');
    expect(run([ME, { id: 11, name: 'Jo Park', status: 'accepted' }])).toBe('Locked in. Everyone in the flock has been told.');
  });
});

describe('App.js keeps askedIds', () => {
  test('both roster loaders store it from the server\'s members and the block list', () => {
    expect(app).toMatch(/import \{ askedMemberIds, notGoingPeople, othersOnPlan, withMoreAsked \} from '\.\/lib\/planAsked';/);
    const stores = app.match(/askedIds: askedMemberIds\(data\.members, blockedIdsRef\.current\)/g) || [];
    expect(stores).toHaveLength(2);
    // One in refreshFlockRoster, one in the plan screen's own read.
    const refresh = app.slice(app.indexOf('const refreshFlockRoster = useCallback('), app.indexOf("const historyReadAtRef = useRef({});"));
    expect(refresh).toContain('askedIds: askedMemberIds(data.members, blockedIdsRef.current)');
    const detail = app.slice(app.indexOf('// Fetch flock members + momentum when opening flock detail overview'), app.indexOf('// Listen for real-time messages via WebSocket'));
    expect(detail).toContain('askedIds: askedMemberIds(data.members, blockedIdsRef.current)');
  });

  test('the list refresh carries it, and a leaver and a block take the person off it', () => {
    expect(app).toContain('askedIds: old.askedIds !== undefined ? old.askedIds : f.askedIds,');
    expect(app).toMatch(/askedIds: Array\.isArray\(f\.askedIds\) \? f\.askedIds\.filter\(a => a !== String\(data\.userId\)\) : f\.askedIds,/);
    expect(app).toMatch(/const askedIds = Array\.isArray\(f\.askedIds\) \? f\.askedIds\.filter\(a => a !== id\) : null;/);
  });
});
