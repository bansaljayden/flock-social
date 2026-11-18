// Run: node --test  (from backend/)
//
// EVENT-LEVEL OBJECT AUTHORIZATION on sockets/handlers.js (an earlier change sweep).
// The handshake, session revalidation, and image restamping were hardened in
// earlier rounds; this file is about what each EVENT may touch once a socket
// is legitimately connected. Findings fixed this round, each pinned below:
//
//   1. send_message ran the BILLED Cloud Vision screen before the membership
//      query, so a non-member (including a member kicked mid-session whose
//      socket was still open) could spend paid moderation calls into a flock
//      they could never deliver into. REST and send_dm both already ordered
//      membership first; the socket flock path was the one inversion.
//   2. Presence (roomUsers) is a cache of room state, and routes/flocks.js
//      revokes room access directly (io.socketsLeave) when a membership ends —
//      which the cache could not observe. A departed member stayed on every
//      later joiner's "online" roster for the life of their connection, and
//      their eventual disconnect announced them by name into a flock they had
//      left. join_flock now cross-checks the adapter's live room set, and
//      revalidateSession reconciles the cache on its 60s timer.
//   3. Flock-scoped ids (join_flock, leave_flock, send_message, typing,
//      update_location, stop_sharing_location, flock_invite) were used raw.
//      Postgres trims whitespace casting to int, so '7 ' + kilobytes of
//      padding passed membership for flock 7 and was echoed verbatim to every
//      member at the typing rate, while App.js === comparisons against the
//      integer id silently discarded the event. All normalized via asId now,
//      like vote_venue/select_venue/flock_invite_response since an earlier change.
//
// Verified-correct-and-pinned (no change needed): vote_venue and select_venue
// authorization, send_dm's block + relationship gates, dm_react's is_hidden
// parity, dm_vote/dm_pin relationship gates, the ephemeral DM block checks,
// friend event relays, and crowd_update's verified-claim gate.
//
// GHOST MODE, for the record: flocks.ghost_mode_enabled is BUDGET anonymity
// (routes/budget.js and routes/billing.js gate the anonymous ghost-commit on
// it). It has nothing to do with location sharing, so update_location has no
// ghost-mode obligation; its privacy controls are membership + mutual blocks,
// both asserted below.
const test = require('node:test');
const assert = require('node:assert');

const pool = require('../config/database');

// Stub the BILLED image screen and the push helper BEFORE handlers.js
// destructures them at require time. moderateText stays real (free, pure).
const moderationMod = require('../utils/moderation');
let visionCalls = 0;
let callLog = null; // when a test installs a call log, VISION markers land in it
moderationMod.moderateImage = async () => {
  visionCalls += 1;
  if (callLog) callLog.push({ text: 'VISION', params: null });
  return { allowed: true };
};
const pushHelper = require('../services/pushHelper');
pushHelper.pushIfOfflineDebounced = async () => {};

const {
  registerHandlers,
  revalidateSession,
  __resetRateLimiters,
  PACKETS_PER_WINDOW,
  PACKET_FLOOD_DISCONNECT,
} = require('../sockets/handlers');
const relationships = require('../utils/relationships');
const { NOT_CONNECTED_MESSAGE } = relationships;

// The DM-relationship answer is cached per pair for 30 seconds (see
// utils/relationships.js). That is process-global state exactly like the event
// buckets, so the tests below start it empty the same way.
const resetRelationshipCache = () => relationships.__test.relationshipCache.clear();

// --- harness (socketSecurity.test.js conventions, plus adapter rooms) -------

function fakeIo() {
  const emitted = [];
  const rooms = new Map(); // room -> Set<socketId>, the adapter's live truth
  return {
    emitted,
    sockets: { sockets: new Map(), adapter: { rooms } },
    to(room) {
      const excluded = [];
      return {
        except(ids) { excluded.push(...ids); return this; },
        emit(event, payload) { emitted.push({ room, event, payload, excluded: [...excluded] }); },
      };
    },
  };
}

// Pass `io` to keep the adapter's room sets in step with join/leave, the way a
// real server does. Omit it and the roster's live-room cross-check sees no room
// set at all, which must mean "cannot verify", never "everyone is stale".
function fakeSocket(id, user, io) {
  const handlers = new Map();
  const emitted = [];
  const rooms = new Set();
  const adapterRooms = io ? io.sockets.adapter.rooms : null;
  const socket = {
    id,
    user,
    rooms,
    handshake: null, // no handshake => no session watchdog timer
    on(event, handler) { handlers.set(event, handler); },
    join(room) {
      rooms.add(room);
      if (adapterRooms) {
        if (!adapterRooms.has(room)) adapterRooms.set(room, new Set());
        adapterRooms.get(room).add(id);
      }
    },
    leave(room) {
      rooms.delete(room);
      if (adapterRooms) adapterRooms.get(room)?.delete(id);
    },
    emit(event, payload) { emitted.push({ target: 'self', event, payload }); },
    to(room) {
      const excluded = [];
      return {
        except(ids) { excluded.push(...ids); return this; },
        emit(event, payload) { emitted.push({ target: room, event, payload, excluded: [...excluded] }); },
      };
    },
    disconnect() { socket.disconnected = true; },
    handlers,
    emitted,
  };
  return socket;
}

function mockPool(routes, calls) {
  const real = pool.query;
  callLog = calls || null;
  pool.query = async (text, params) => {
    if (calls) calls.push({ text: String(text), params });
    for (const [pattern, rows, rowCount] of routes) {
      if (pattern.test(text)) {
        const resolved = typeof rows === 'function' ? rows(params) : rows;
        return {
          rows: resolved,
          rowCount: rowCount === undefined ? resolved.length : rowCount,
        };
      }
    }
    throw new Error(`unexpected query: ${String(text).replace(/\s+/g, ' ').slice(0, 90)}`);
  };
  return () => { pool.query = real; callLog = null; };
}

const fire = (socket, event, ...args) => socket.handlers.get(event)(...args);
const errorsOf = (socket) => socket.emitted.filter((e) => e.event === 'error').map((e) => e.payload.message);

const MEMBERSHIP = /SELECT id FROM flock_members WHERE flock_id = \$1 AND user_id = \$2 AND status = 'accepted'/;
const BLOCK_PAIR = /blocker_id = \$1 AND blocked_id = \$2/;
const INVISIBLE = /SELECT blocked_id AS id FROM user_blocks/;
const RELATIONSHIP = /SELECT 1 WHERE EXISTS/;
const PNG = 'data:image/png;base64,AAAA';

// --- 1. send_message: membership gates the BILLED image screen --------------

test('a non-member cannot spend a billed Vision call through send_message', async () => {
  __resetRateLimiters();
  visionCalls = 0;
  const calls = [];
  const restore = mockPool([[MEMBERSHIP, []]], calls);
  try {
    const s = fakeSocket('out', { id: 100, name: 'Mallory' });
    registerHandlers(fakeIo(), s);
    await fire(s, 'send_message', { flockId: 4100, message_text: 'hi', message_type: 'image', image_url: PNG });

    assert.deepStrictEqual(errorsOf(s), ["You're no longer in this plan."]);
    assert.strictEqual(visionCalls, 0,
      'the paid moderation call ran before the membership query — a stranger was spending money');
    assert.ok(!calls.some((c) => /INSERT INTO messages/.test(c.text)), 'nothing may be persisted');
  } finally { restore(); }
});

test('the FREE image refusals still come before membership, matching the REST validator chain', async () => {
  __resetRateLimiters();
  visionCalls = 0;
  const calls = [];
  const restore = mockPool([[MEMBERSHIP, []]], calls);
  try {
    const s = fakeSocket('out2', { id: 101, name: 'Mallory' });
    registerHandlers(fakeIo(), s);
    await fire(s, 'send_message', { flockId: 4100, message_type: 'image', image_url: 'data:image/bmp;base64,AAAA' });

    assert.deepStrictEqual(errorsOf(s), ['Unsupported image format']);
    assert.strictEqual(calls.length, 0, 'a format refusal costs nothing, so it must not cost a query either');
    assert.strictEqual(visionCalls, 0);
  } finally { restore(); }
});

test('a member image send is billed exactly once, strictly after membership is confirmed', async () => {
  __resetRateLimiters();
  visionCalls = 0;
  const calls = [];
  const restore = mockPool([
    [/user_id != \$2/, [{ user_id: 202 }]],
    [MEMBERSHIP, [{ id: 1 }]],
    [/SELECT name FROM flocks WHERE id = \$1/, [{ name: 'Trip' }]],
    [INVISIBLE, []],
    // The sender's ban, read again after the screen: not banned.
    [/SELECT 1 FROM users WHERE id = \$1 AND is_banned IS TRUE/, []],
    [/INSERT INTO messages/, (params) => [{ id: 9, flock_id: params[0], sender_id: params[1], message_text: params[2], image_url: params[5] }]],
  ], calls);
  try {
    const io = fakeIo();
    const s = fakeSocket('member', { id: 201, name: 'Ava' }, io);
    registerHandlers(io, s);
    await fire(s, 'send_message', { flockId: 4101, message_text: '', message_type: 'image', image_url: PNG });

    assert.strictEqual(visionCalls, 1);
    const memberIdx = calls.findIndex((c) => MEMBERSHIP.test(c.text));
    const visionIdx = calls.findIndex((c) => c.text === 'VISION');
    assert.ok(memberIdx >= 0 && visionIdx > memberIdx,
      'the billed call must come after the membership row is confirmed');
    assert.ok(calls.some((c) => /INSERT INTO messages/.test(c.text)));
    assert.ok(io.emitted.some((e) => e.room === 'user:202' && e.event === 'new_message'),
      'delivery fans out per accepted member');
  } finally { restore(); }
});

// --- 2. revoked membership mid-session: emit handlers re-read the database --

test('a socket still sitting in the room cannot send, vote, type or share location once its membership row is gone', async () => {
  __resetRateLimiters();
  let memberRows = [{ id: 1 }];
  const calls = [];
  const restore = mockPool([
    [MEMBERSHIP, () => memberRows],
    [INVISIBLE, []],
  ], calls);
  try {
    const io = fakeIo();
    const s = fakeSocket('kicked', { id: 210, name: 'Kicked' }, io);
    registerHandlers(io, s);

    await fire(s, 'join_flock', 4102);
    assert.ok(s.rooms.has('flock:4102'), 'joined while a member');

    // The membership ends (kick/leave); the socket is still in the room.
    memberRows = [];
    calls.length = 0;

    await fire(s, 'send_message', { flockId: 4102, message_text: 'still here?' });
    assert.deepStrictEqual(errorsOf(s).slice(-1), ["You're no longer in this plan."]);
    assert.ok(!calls.some((c) => /INSERT INTO messages/.test(c.text)));

    await fire(s, 'vote_venue', { flockId: 4102, venue_name: 'Bar' });
    assert.deepStrictEqual(errorsOf(s).slice(-1), ["You're no longer in this plan."]);
    assert.ok(!calls.some((c) => /INSERT INTO venue_votes/.test(c.text)));

    await fire(s, 'typing', 4102);
    await fire(s, 'update_location', { flockId: 4102, lat: 1, lng: 2 });
    assert.ok(!io.emitted.some((e) => e.event === 'user_typing'), 'typing must re-read membership at emit time');
    assert.ok(!io.emitted.some((e) => e.event === 'location_update'), 'location must re-read membership at emit time');
  } finally { restore(); }
});

// --- 3. presence cannot outlive a membership the REST path revoked ----------

test('the joiner roster drops presence entries whose socket the room no longer holds', async () => {
  __resetRateLimiters();
  const restore = mockPool([
    [MEMBERSHIP, [{ id: 1 }]],
    [INVISIBLE, []],
  ]);
  try {
    const io = fakeIo();
    const ex = fakeSocket('ex', { id: 501, name: 'Departed' }, io);
    const me = fakeSocket('me', { id: 502, name: 'Me' }, io);
    registerHandlers(io, ex);
    registerHandlers(io, me);

    await fire(ex, 'join_flock', 4209);

    // routes/flocks.js POST /:id/leave: io.in('user:501').socketsLeave(...)
    // removes the socket from the ROOM; the presence cache cannot see it.
    io.sockets.adapter.rooms.get('flock:4209').delete('ex');
    ex.rooms.delete('flock:4209');

    await fire(me, 'join_flock', 4209);
    const roster = me.emitted.find((e) => e.event === 'room_members').payload;
    const ids = roster.members.map((m) => m.userId);
    assert.ok(!ids.includes(501),
      'a member whose room access was revoked over REST must not be shown as online in that flock');
    assert.ok(ids.includes(502), 'the joiner themselves is still listed');
  } finally { restore(); }
});

test('revalidateSession reconciles the presence cache with the rooms the socket actually holds', async () => {
  __resetRateLimiters();
  const jwt = require('jsonwebtoken');
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'authz-sweep-test-secret';
  const token = jwt.sign({ userId: 601, tv: 0 }, process.env.JWT_SECRET, { expiresIn: '24h' });

  const restore = mockPool([
    [MEMBERSHIP, [{ id: 1 }]],
    [INVISIBLE, []],
    [/FROM users WHERE id = \$1/, [{ id: 601, is_banned: false, token_version: 0, name: 'Ghost' }]],
  ]);
  try {
    const ghost = fakeSocket('ghost', { id: 601, name: 'Ghost' }); // no adapter wiring on purpose
    registerHandlers(fakeIo(), ghost);
    await fire(ghost, 'join_flock', 4210);

    // Room access revoked server-side; the socket keeps only its user room.
    ghost.rooms.delete('flock:4210');
    ghost.handshake = { auth: { token } };

    // Without the reconciliation, a joiner whose broadcaster exposes no room
    // set (so the live cross-check cannot run) still saw the ghost as online.
    const witness1 = fakeSocket('w1', { id: 602, name: 'W1' });
    registerHandlers(fakeIo(), witness1);
    await fire(witness1, 'join_flock', 4210);
    const before = witness1.emitted.find((e) => e.event === 'room_members').payload.members.map((m) => m.userId);
    assert.ok(before.includes(601), 'precondition: the stale entry exists until the sweep runs');

    assert.strictEqual(await revalidateSession(ghost), null, 'a healthy session is not revoked by losing a room');

    const witness2 = fakeSocket('w2', { id: 603, name: 'W2' });
    registerHandlers(fakeIo(), witness2);
    await fire(witness2, 'join_flock', 4210);
    const after = witness2.emitted.find((e) => e.event === 'room_members').payload.members.map((m) => m.userId);
    assert.ok(!after.includes(601),
      'the 60s sweep must purge presence entries for rooms the socket no longer holds');
  } finally {
    restore();
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  }
});

// --- 4. flock-scoped id hygiene: canonical integers, junk refused pre-query --

test('join_flock refuses unparseable ids before any query and joins the canonical room otherwise', async () => {
  __resetRateLimiters();
  const calls = [];
  const restore = mockPool([
    [MEMBERSHIP, [{ id: 1 }]],
    [INVISIBLE, []],
  ], calls);
  try {
    const io = fakeIo();
    const s = fakeSocket('canon', { id: 700, name: 'Canon' }, io);
    registerHandlers(io, s);

    for (const junk of ['abc', '7abc', 1e20, -3, 0, 2.5, {}, [4300], '']) {
      await fire(s, 'join_flock', junk);
    }
    assert.strictEqual(calls.length, 0, 'an id no flock can have must not cost a query');
    assert.deepStrictEqual([...s.rooms].filter((r) => r.startsWith('flock:')), []);

    // Whitespace-padded ids canonicalize instead of minting phantom rooms:
    // Postgres would have trimmed ' 4300 ' to 4300 while the room name kept
    // the spaces, splitting the flock across rooms nobody else is in.
    await fire(s, 'join_flock', ' 4300 ');
    assert.deepStrictEqual([...s.rooms].filter((r) => r.startsWith('flock:')), ['flock:4300']);
    const roster = s.emitted.find((e) => e.event === 'room_members').payload;
    assert.strictEqual(roster.flockId, 4300, 'the echoed id is the canonical integer App.js compares with ===');
  } finally { restore(); }
});

test('typing echoes the canonical integer id and never a raw client spelling', async () => {
  __resetRateLimiters();
  const calls = [];
  const restore = mockPool([
    [/user_id != \$2/, [{ user_id: 702 }]],
    [MEMBERSHIP, [{ id: 1 }]],
    [INVISIBLE, []],
  ], calls);
  try {
    const io = fakeIo();
    const s = fakeSocket('typer', { id: 701, name: 'Typer' }, io);
    registerHandlers(io, s);

    await fire(s, 'typing', '4301   ');
    const typing = io.emitted.find((e) => e.event === 'user_typing');
    assert.strictEqual(typing.payload.flockId, 4301,
      'the raw spelling used to be fanned out verbatim to every member');
    assert.strictEqual(typing.room, 'user:702');

    calls.length = 0;
    io.emitted.length = 0;
    await fire(s, 'typing', '4301abc');
    assert.strictEqual(calls.length, 0, 'junk ids are refused before the membership query');
    assert.strictEqual(io.emitted.length, 0);
  } finally { restore(); }
});

test('leave_flock detaches on any id but announces only for a real membership', async () => {
  __resetRateLimiters();
  let memberRows = [{ id: 1 }];
  const calls = [];
  const restore = mockPool([
    [MEMBERSHIP, () => memberRows],
    [INVISIBLE, []],
  ], calls);
  try {
    const io = fakeIo();
    const s = fakeSocket('leaver', { id: 703, name: 'Leaver' }, io);
    registerHandlers(io, s);

    await fire(s, 'leave_flock', 'not-a-flock');
    assert.strictEqual(calls.length, 0, 'an impossible id has nothing to verify or announce');
    assert.ok(!s.emitted.some((e) => e.event === 'member_offline'));

    // A non-member naming a real id detaches silently (an earlier change rule).
    memberRows = [];
    await fire(s, 'leave_flock', 4302);
    assert.ok(!s.emitted.some((e) => e.event === 'member_offline'),
      'a stranger must not push presence events into a guessed flock');
  } finally { restore(); }
});

test('stop_sharing_location requires membership and reaches the pin\'s holders', async () => {
  // The audience moved from the flock ROOM to the same per-member fan-out
  // update_location uses, because those are the people holding a pin: the room
  // holds only whoever is on that chat screen right now, so a member on the Map
  // tab got the pin and never the stop. The membership gate and the id
  // coercion, which is what this test was originally about, are unchanged.
  __resetRateLimiters();
  let memberRows = [];
  const restore = mockPool([
    [/user_id != \$2/, [{ user_id: 901 }]],
    [MEMBERSHIP, () => memberRows],
    [INVISIBLE, []],
  ]);
  try {
    const io = fakeIo();
    const s = fakeSocket('sharer', { id: 704, name: 'Sharer' }, io);
    registerHandlers(io, s);

    await fire(s, 'stop_sharing_location', { flockId: 4303 });
    assert.ok(!io.emitted.some((e) => e.event === 'member_stopped_sharing'), 'non-member: silent');

    memberRows = [{ id: 1 }];
    await fire(s, 'stop_sharing_location', { flockId: '4303' });
    const stop = io.emitted.find((e) => e.event === 'member_stopped_sharing');
    assert.ok(stop, 'a member who stops sharing tells nobody');
    assert.strictEqual(stop.room, 'user:901');
    assert.strictEqual(stop.payload.flockId, 4303, 'string ids are coerced before they reach a payload');
  } finally { restore(); }
});

// --- 5. update_location: DB-derived fan-out, blocks, no client redirection --

test('update_location fans out only to accepted members and never to blocked peers', async () => {
  __resetRateLimiters();
  const restore = mockPool([
    [/user_id != \$2/, [{ user_id: 801 }, { user_id: 802 }]],
    [MEMBERSHIP, [{ id: 1 }]],
    [INVISIBLE, [{ id: 802 }]],
  ]);
  try {
    const io = fakeIo();
    const s = fakeSocket('walker', { id: 800, name: 'Walker' }, io);
    registerHandlers(io, s);

    await fire(s, 'update_location', { flockId: 4304, lat: 40.7, lng: -74.0 });
    const sent = io.emitted.filter((e) => e.event === 'location_update');
    const targets = sent.map((e) => e.room);
    assert.deepStrictEqual(targets, ['user:801'],
      'recipients come from the flock_members read at emit time, minus blocked pairs — the payload cannot be redirected by a client-supplied id');
    // The position names its flock, so a client in two flocks can keep the
    // two apart; the stop event has always carried it.
    assert.strictEqual(sent[0].payload.flockId, 4304);
    assert.deepStrictEqual(Object.keys(sent[0].payload).sort(),
      ['flockId', 'lat', 'lng', 'name', 'timestamp', 'userId']);
  } finally { restore(); }
});

// "On my way" rides on the pin. The three optional fields are copied only when
// they are exactly one of the allowed values, seats only with a car, and a
// packet with none of them keeps the six-key shape the test above pins.
test('update_location forwards a valid travel state and drops an invalid one', async () => {
  __resetRateLimiters();
  const restore = mockPool([
    [/user_id != \$2/, [{ user_id: 811 }]],
    [MEMBERSHIP, [{ id: 1 }]],
    [INVISIBLE, []],
  ]);
  try {
    const io = fakeIo();
    const s = fakeSocket('driver', { id: 810, name: 'Driver' }, io);
    registerHandlers(io, s);

    await fire(s, 'update_location', { flockId: 4310, lat: 40.7, lng: -74.0, intent: 'omw', mode: 'drive', seats: 2 });
    let sent = io.emitted.filter((e) => e.event === 'location_update');
    assert.strictEqual(sent.length, 1);
    assert.deepStrictEqual(Object.keys(sent[0].payload).sort(),
      ['flockId', 'intent', 'lat', 'lng', 'mode', 'name', 'seats', 'timestamp', 'userId']);
    assert.strictEqual(sent[0].payload.intent, 'omw');
    assert.strictEqual(sent[0].payload.mode, 'drive');
    assert.strictEqual(sent[0].payload.seats, 2);

    // Junk is dropped field by field, never forwarded, and never fatal.
    io.emitted.length = 0;
    __resetRateLimiters();
    await fire(s, 'update_location', { flockId: 4310, lat: 40.7, lng: -74.0, intent: 'teleport', mode: 5, seats: 99 });
    sent = io.emitted.filter((e) => e.event === 'location_update');
    assert.strictEqual(sent.length, 1, 'bad travel fields do not cost the pin');
    assert.deepStrictEqual(Object.keys(sent[0].payload).sort(),
      ['flockId', 'lat', 'lng', 'name', 'timestamp', 'userId']);

    // Seats without a car are a shape, not a fact; a fractional or wide count
    // is dropped; a string is not a number.
    for (const bad of [
      { mode: 'walk', seats: 2 },
      { mode: 'drive', seats: 2.5 },
      { mode: 'drive', seats: 9 },
      { mode: 'drive', seats: -1 },
      { mode: 'drive', seats: '2' },
    ]) {
      io.emitted.length = 0;
      __resetRateLimiters();
      await fire(s, 'update_location', { flockId: 4310, lat: 40.7, lng: -74.0, ...bad });
      sent = io.emitted.filter((e) => e.event === 'location_update');
      assert.strictEqual(sent.length, 1);
      assert.ok(!('seats' in sent[0].payload), `seats leaked for ${JSON.stringify(bad)}`);
    }
  } finally { restore(); }
});

test('update_location refuses coordinates that are not coordinates', async () => {
  __resetRateLimiters();
  const calls = [];
  const restore = mockPool([[MEMBERSHIP, [{ id: 1 }]], [INVISIBLE, []], [/user_id != \$2/, []]], calls);
  try {
    const io = fakeIo();
    const s = fakeSocket('nan', { id: 803, name: 'NaN' }, io);
    registerHandlers(io, s);
    for (const [lat, lng] of [[NaN, 0], [0, Infinity], ['40', '-74'], [91, 0], [0, 181], [null, null]]) {
      await fire(s, 'update_location', { flockId: 4305, lat, lng });
    }
    assert.strictEqual(io.emitted.filter((e) => e.event === 'location_update').length, 0);
    assert.strictEqual(calls.length, 0, 'bad coordinates are refused before the membership query');
  } finally { restore(); }
});

// --- 6. select_venue: creator-only, pinned ----------------------------------

test('select_venue refuses everyone but the creator and block-filters the announcement', async () => {
  __resetRateLimiters();
  const calls = [];
  const restore = mockPool([
    [/SELECT creator_id(, venue_name)? FROM flocks WHERE id = \$1/, [{ creator_id: 900, venue_name: null }]],
    [/UPDATE flocks/, [], 1],
    [INVISIBLE, [{ id: 905 }]],
  ], calls);
  try {
    const io = fakeIo();
    const member = fakeSocket('notcreator', { id: 901, name: 'Member' }, io);
    registerHandlers(io, member);
    await fire(member, 'select_venue', { flockId: 4306, venue_name: 'Bar' });
    assert.deepStrictEqual(errorsOf(member), ['Only the flock creator can select a venue']);
    assert.ok(!calls.some((c) => /UPDATE flocks/.test(c.text)), 'no write for a non-creator');

    const creator = fakeSocket('creator', { id: 900, name: 'Creator' }, io);
    registerHandlers(io, creator);
    await fire(creator, 'select_venue', { flockId: 4306, venue_name: 'Bar' });
    assert.ok(calls.some((c) => /UPDATE flocks/.test(c.text)));
    const announced = io.emitted.find((e) => e.event === 'venue_selected');
    assert.strictEqual(announced.room, 'flock:4306');
    assert.deepStrictEqual(announced.excluded, ['user:905'],
      'a member who blocked the creator must not get the toast naming them');
  } finally { restore(); }
});

test('vote_venue uses the REST closure reasons for completed and cancelled flocks', async () => {
  __resetRateLimiters();
  let status = 'completed';
  const calls = [];
  const restore = mockPool([
    [MEMBERSHIP, [{ id: 1 }]],
    [/SELECT status FROM flocks WHERE id = \$1/, () => [{ status }]],
  ], calls);
  try {
    const cases = [
      ['completed', 'This plan is finished, so its venue vote is closed'],
      ['cancelled', 'This plan was cancelled, so its venue vote is closed'],
    ];
    for (const [nextStatus, message] of cases) {
      status = nextStatus;
      const s = fakeSocket(`vote-${nextStatus}`, { id: 210, name: 'Member' });
      registerHandlers(fakeIo(), s);

      await fire(s, 'vote_venue', { flockId: 4102, venue_name: 'Bar' });

      assert.deepStrictEqual(errorsOf(s), [message]);
    }
    assert.strictEqual(calls.filter((c) => /SELECT status FROM flocks/.test(c.text)).length, 2);
    assert.ok(!calls.some((c) => /INSERT INTO venue_votes/.test(c.text)),
      'closed voting must be refused before the transaction starts');
  } finally { restore(); }
});

test('vote_venue: a plan cancelled between the closure check and the write records nothing', async () => {
  __resetRateLimiters();
  let reads = 0;
  const calls = [];
  const restore = mockPool([
    [MEMBERSHIP, [{ id: 1 }]],
    // Open on the check before the transaction; cancelled by the time the
    // write reads it back. The write itself carries the status rule, so the
    // fixture answers it with nothing written.
    [/SELECT status FROM flocks WHERE id = \$1/, () => [{ status: reads++ === 0 ? 'planning' : 'cancelled' }]],
    // The plan's row, locked after flockvote: and before any vote row
    // (routes/venues.js VOTE_PLAN_LOCK_SQL). A cancel does not remove it.
    [/SELECT id FROM flocks WHERE id = \$1 FOR KEY SHARE/, [{ id: 4102 }]],
    [/DELETE FROM venue_votes/, []],
    [/INSERT INTO venue_votes/, [], 0],
  ], calls);
  // The vote runs on a checked-out client (advisory lock), which mockPool
  // does not cover; BEGIN, the lock and ROLLBACK are answered here.
  const realConnect = pool.connect;
  const txn = [];
  pool.connect = async () => ({
    query: (text, params) => {
      if (/^\s*(BEGIN|COMMIT|ROLLBACK|SELECT pg_advisory)/i.test(text)) {
        txn.push(text.trim().split(/\s+/)[0].toUpperCase());
        return Promise.resolve({ rows: [] });
      }
      return pool.query(text, params);
    },
    release: () => {},
  });
  try {
    const io = fakeIo();
    const s = fakeSocket('race-vote', { id: 211, name: 'Member' }, io);
    registerHandlers(io, s);

    await fire(s, 'vote_venue', { flockId: 4102, venue_name: 'Bar' });

    assert.deepStrictEqual(errorsOf(s), ['This plan was cancelled, so its venue vote is closed']);
    assert.ok(txn.includes('ROLLBACK'), 'a write that did not land must be rolled back');
    assert.ok(!txn.includes('COMMIT'), 'and never committed');
    const insert = calls.find((c) => /INSERT INTO venue_votes/.test(c.text));
    assert.ok(insert, 'the write is what decides, so it must run');
    assert.match(insert.text, /WHERE EXISTS \(SELECT 1 FROM flocks WHERE id = \$1::int AND status NOT IN \('completed', 'cancelled'\)\)/);
    assert.strictEqual(io.emitted.filter((e) => e.event === 'new_vote').length, 0,
      'a vote that was not recorded must not be announced');
    assert.ok(!calls.some((c) => /FROM venue_votes vv/.test(c.text)), 'no tally is read for a refused vote');
  } finally { pool.connect = realConnect; restore(); }
});

test('vote_venue: a write that lands nothing on a plan the re-read still calls open is rolled back, not committed', async () => {
  __resetRateLimiters();
  const calls = [];
  const restore = mockPool([
    [MEMBERSHIP, [{ id: 1 }]],
    // Open on both reads; the write still lands nothing (a status the
    // statement's NOT IN cannot read as open). Nothing explains it, so the
    // transaction is rolled back and the caller is asked to try again.
    [/SELECT status FROM flocks WHERE id = \$1/, [{ status: 'planning' }]],
    [/SELECT id FROM flocks WHERE id = \$1 FOR KEY SHARE/, [{ id: 4103 }]],
    [/DELETE FROM venue_votes/, []],
    [/INSERT INTO venue_votes/, [], 0],
  ], calls);
  const realConnect = pool.connect;
  const txn = [];
  const viaClient = [];
  pool.connect = async () => ({
    query: (text, params) => {
      viaClient.push(String(text).replace(/\s+/g, ' ').trim());
      if (/^\s*(BEGIN|COMMIT|ROLLBACK|SELECT pg_advisory)/i.test(text)) {
        txn.push(text.trim().split(/\s+/)[0].toUpperCase());
        return Promise.resolve({ rows: [] });
      }
      return pool.query(text, params);
    },
    release: () => {},
  });
  try {
    const io = fakeIo();
    const s = fakeSocket('race-vote-open', { id: 212, name: 'Member' }, io);
    registerHandlers(io, s);

    await fire(s, 'vote_venue', { flockId: 4103, venue_name: 'Bar' });

    assert.deepStrictEqual(errorsOf(s), ['The plan changed while your vote was being saved. Try again.']);
    assert.ok(txn.includes('ROLLBACK'), 'a write that did not land must be rolled back');
    assert.ok(!txn.includes('COMMIT'), 'and never committed');
    assert.strictEqual(viaClient.filter((t) => /^SELECT status FROM flocks/.test(t)).length, 1,
      'the re-read runs on the transaction client, so a burst of refused votes cannot exhaust the pool');
    assert.strictEqual(io.emitted.filter((e) => e.event === 'new_vote').length, 0,
      'a vote that was not recorded must not be announced');
  } finally { pool.connect = realConnect; restore(); }
});

test('select_venue rejects a malformed place id before reading or writing the flock', async () => {
  __resetRateLimiters();
  const calls = [];
  const restore = mockPool([], calls);
  try {
    const s = fakeSocket('badplace', { id: 900, name: 'Creator' });
    registerHandlers(fakeIo(), s);

    await fire(s, 'select_venue', { flockId: 4306, venue_name: 'Bar', venue_id: 'abc' });

    assert.deepStrictEqual(errorsOf(s), ['Invalid venue id']);
    assert.deepStrictEqual(calls, [], 'an invalid venue id must be refused before any query');
  } finally { restore(); }
});

test('select_venue cannot reopen a completed or cancelled flock', async () => {
  __resetRateLimiters();
  const calls = [];
  const restore = mockPool([
    [/SELECT creator_id(, venue_name)? FROM flocks WHERE id = \$1/, [{ creator_id: 900, venue_name: null }]],
    [/UPDATE flocks/, [], 0],
  ], calls);
  try {
    const io = fakeIo();
    const s = fakeSocket('closed', { id: 900, name: 'Creator' }, io);
    registerHandlers(io, s);

    await fire(s, 'select_venue', {
      flockId: 4306,
      venue_name: 'Bar',
      venue_id: 'ChIJvenue123456',
    });

    const update = calls.find((c) => /UPDATE flocks/.test(c.text));
    assert.ok(update, 'the creator check must still reach the guarded update');
    assert.match(update.text, /WHERE id = \$4 AND status NOT IN \('completed', 'cancelled'\)/);
    assert.deepStrictEqual(errorsOf(s), ['This plan is finished and cannot be reopened']);
    assert.strictEqual(io.emitted.some((e) => e.event === 'venue_selected'), false,
      'a rejected update must not announce a venue selection');
  } finally { restore(); }
});

// --- 7. DMs: blocks and relationships hold at the socket layer --------------

test('send_dm refuses a blocked pair and a stranger, and persists nothing either way', async () => {
  __resetRateLimiters();
  let blockRows = [{ '?column?': 1 }];
  const calls = [];
  const restore = mockPool([
    [BLOCK_PAIR, () => blockRows],
    [RELATIONSHIP, []],
  ], calls);
  try {
    const s = fakeSocket('dm', { id: 1001, name: 'Sender' });
    registerHandlers(fakeIo(), s);

    await fire(s, 'send_dm', { receiverId: 1002, message_text: 'hi' });
    assert.deepStrictEqual(errorsOf(s), ['You can no longer message this user.']);

    blockRows = [];
    await fire(s, 'send_dm', { receiverId: 1003, message_text: 'hi' });
    assert.deepStrictEqual(errorsOf(s).slice(-1), [NOT_CONNECTED_MESSAGE],
      'no relationship, no DM — the REST route already refuses this with a 403');

    assert.ok(!calls.some((c) => /INSERT INTO direct_messages/.test(c.text)));
    assert.ok(!calls.some((c) => /SELECT id, name FROM users/.test(c.text)),
      'the receiver-exists lookup must not run for a refused sender — it would be a user-id oracle');
  } finally { restore(); }
});

test('dm_react refuses hidden messages and non-participants', async () => {
  __resetRateLimiters();
  const calls = [];
  let dmRows = [];
  const restore = mockPool([
    [/COALESCE\(is_hidden, false\) = false/, () => dmRows],
  ], calls);
  try {
    const io = fakeIo();
    const s = fakeSocket('reactor', { id: 1100, name: 'Reactor' }, io);
    registerHandlers(io, s);

    // Moderator-hidden DM: same 404-shaped silence as the REST twin.
    await fire(s, 'dm_react', { dmId: 5, emoji: '🔥' });
    assert.ok(!calls.some((c) => /INSERT INTO dm_emoji_reactions/.test(c.text)));
    assert.ok(!s.emitted.some((e) => e.event === 'dm_reaction_added'));

    // A DM between two OTHER people: the participant check refuses it.
    dmRows = [{ sender_id: 1101, receiver_id: 1102 }];
    await fire(s, 'dm_react', { dmId: 6, emoji: '🔥' });
    assert.ok(!calls.some((c) => /INSERT INTO dm_emoji_reactions/.test(c.text)));
    assert.ok(!s.emitted.some((e) => e.event === 'dm_reaction_added'));
  } finally { restore(); }
});

test('dm_vote_venue and dm_pin_venue refuse a pair with no relationship before any write', async () => {
  __resetRateLimiters();
  const calls = [];
  const restore = mockPool([
    [BLOCK_PAIR, []],
    [RELATIONSHIP, []],
  ], calls);
  try {
    const s = fakeSocket('pinner', { id: 1200, name: 'Pinner' });
    registerHandlers(fakeIo(), s);

    await fire(s, 'dm_vote_venue', { receiverId: 1201, venue_name: 'Bar' });
    await fire(s, 'dm_pin_venue', { receiverId: 1201, venue_name: 'Bar' });
    assert.ok(!calls.some((c) => /dm_venue_votes|dm_pinned_venues/.test(c.text)),
      'dm_pinned_venues upserts on the PAIR — an outsider write overwrites two other people\'s pin');
    assert.ok(!s.emitted.some((e) => e.event === 'dm_new_vote' || e.event === 'dm_venue_pinned'));
  } finally { restore(); }
});

test('ephemeral DM events (typing, location) enforce blocks at the socket layer', async () => {
  __resetRateLimiters();
  resetRelationshipCache();
  const restore = mockPool([
    [BLOCK_PAIR, [{ '?column?': 1 }]],
  ]);
  try {
    const s = fakeSocket('eph', { id: 1301, name: 'Eph' });
    registerHandlers(fakeIo(), s);

    await fire(s, 'dm_typing', { receiverId: 1302 });
    await fire(s, 'dm_share_location', { receiverId: 1302, lat: 1, lng: 2 });
    await fire(s, 'dm_stop_typing', { receiverId: 1302 });
    await fire(s, 'dm_stop_sharing_location', { receiverId: 1302 });
    assert.strictEqual(s.emitted.length, 0,
      'a blocked pair exchanges nothing, not even typing dots or a location ping');
    // The block check comes FIRST and is the only query needed to refuse a
    // blocked pair. The relationship check added below must not be reachable
    // around it, and must not be paid for once the answer is already no.
  } finally { restore(); }
});

// --- 7b. an earlier change: ephemeral DM events also require a relationship ----------
//
// An earlier change let typing and location stop at the block check because send_dm
// admitted any existing user, so these four could reach nobody a message could
// not already reach. An earlier change closed send_dm behind hasDmRelationship and left
// them behind, which made them the only remaining way into a stranger's client:
// a name and live coordinates written straight into the pin App.js draws for
// whoever the victim is actually talking to, and a stop event that blanks it.

test('a stranger cannot push typing or live location into an account they have no DM relationship with', async () => {
  __resetRateLimiters();
  resetRelationshipCache();
  const calls = [];
  const restore = mockPool([
    [BLOCK_PAIR, []],            // nobody has blocked anybody
    [RELATIONSHIP, []],          // and these two have never spoken
  ], calls);
  try {
    const s = fakeSocket('stranger', { id: 1310, name: 'Mallory' });
    registerHandlers(fakeIo(), s);

    await fire(s, 'dm_share_location', { receiverId: 1311, lat: 40.7, lng: -74 });
    await fire(s, 'dm_stop_sharing_location', { receiverId: 1311 });
    await fire(s, 'dm_typing', { receiverId: 1311 });
    await fire(s, 'dm_stop_typing', { receiverId: 1311 });

    assert.strictEqual(s.emitted.length, 0,
      'not blocked is not the same as connected, and an unrelated account gets nothing');
    assert.ok(calls.some((c) => RELATIONSHIP.test(c.text)), 'the relationship really was asked about');
  } finally { restore(); }
});

test('a connected pair still exchanges typing and location, and pays one relationship query for the burst', async () => {
  __resetRateLimiters();
  resetRelationshipCache();
  const calls = [];
  const restore = mockPool([
    [BLOCK_PAIR, []],
    [RELATIONSHIP, [{ '?column?': 1 }]],
  ], calls);
  try {
    const s = fakeSocket('friend', { id: 1320, name: 'Ava' });
    registerHandlers(fakeIo(), s);

    for (let i = 0; i < 5; i++) await fire(s, 'dm_typing', { receiverId: 1321 });
    await fire(s, 'dm_share_location', { receiverId: 1321, lat: 40.7, lng: -74 });

    assert.strictEqual(s.emitted.filter((e) => e.event === 'dm_user_typing').length, 5);
    assert.ok(s.emitted.some((e) => e.event === 'dm_location_update'));
    assert.strictEqual(calls.filter((c) => RELATIONSHIP.test(c.text)).length, 1,
      'a per-keystroke event must not mean a per-keystroke query, so the pair answer is cached');
  } finally { restore(); }
});

// --- 7c. an earlier change: a DM tally or pin says WHICH conversation it belongs to --

test('dm_new_vote and dm_venue_pinned name the other side of the conversation, per recipient', async () => {
  __resetRateLimiters();
  resetRelationshipCache();
  const restore = mockPool([
    [BLOCK_PAIR, []],
    [RELATIONSHIP, [{ '?column?': 1 }]],
    [/FROM dm_venue_votes WHERE user1_id/, []],
    [/DELETE FROM dm_venue_votes/, []],
    [/INSERT INTO dm_venue_votes/, []],
    [/FROM dm_venue_votes vv JOIN users/, [{ venue_name: 'Bar', venue_id: null, vote_count: '1', voters: ['Ava'] }]],
    [/INSERT INTO dm_pinned_venues/, []],
  ]);
  // dm_vote_venue serializes its toggle on a checked-out client (advisory
  // lock), which mockPool does not cover.
  const realConnect = pool.connect;
  try {
    pool.connect = async () => ({
      query: (text, params) => (/^\s*(BEGIN|COMMIT|ROLLBACK|SELECT pg_advisory)/i.test(text)
        ? Promise.resolve({ rows: [] })
        : pool.query(text, params)),
      release: () => {},
    });

    const io = fakeIo();
    const s = fakeSocket('voter', { id: 1330, name: 'Ava' }, io);
    registerHandlers(io, s);

    await fire(s, 'dm_vote_venue', { receiverId: 1331, venue_name: 'Bar' });
    await fire(s, 'dm_pin_venue', { receiverId: 1331, venue_name: 'Bar' });

    const toThem = s.emitted.filter((e) => e.target === 'user:1331');
    // The voter's own copy leaves through io and not back down this socket,
    // because an account holds up to MAX_SOCKETS_PER_USER of them and the other
    // devices need the same tally. `withUserId` is what this test is about and
    // it is unchanged by that: the room the echo goes to and the id inside it
    // are two different questions.
    const toMe = io.emitted.filter((e) => e.event === 'dm_new_vote' || e.event === 'dm_venue_pinned');
    assert.strictEqual(toThem.length, 2);
    assert.strictEqual(toMe.length, 2);
    for (const e of toMe) {
      assert.strictEqual(e.room, 'user:1330', 'addressed to the account, not to one socket');
    }
    for (const e of toThem) {
      assert.strictEqual(e.payload.withUserId, 1330, 'the recipient is told who the thread is with: the sender');
    }
    for (const e of toMe) {
      assert.strictEqual(e.payload.withUserId, 1331,
        'voter and pinned_by are the SENDER in both copies, so the echo identified no conversation and a vote in one thread redrew the card in whichever thread was open');
    }
  } finally { restore(); pool.connect = realConnect; }
});

// --- 7d. an earlier change: one ceiling over every inbound packet -------------------
//
// The per-event buckets are keyed on the event NAME, which left two free ways
// past them: cycle through the handler list instead of hammering one name (the
// budgets add up to roughly 500 packets per ten seconds before anything is
// refused), or send an event name nobody registered, which was not metered at
// all because the meter lives inside the handlers.

test('one socket cannot spend more than the global packet ceiling, whatever it names the events', () => {
  __resetRateLimiters();
  const s = fakeSocket('flooder', { id: 1340, name: 'Flooder' });
  let delivered = 0;
  s.use = (fn) => { s.middleware = fn; };
  registerHandlers(fakeIo(), s);
  assert.strictEqual(typeof s.middleware, 'function', 'the ceiling has to be installed on a real socket');

  for (let i = 0; i < PACKETS_PER_WINDOW; i++) s.middleware(['whatever_' + i], () => { delivered++; });
  assert.strictEqual(delivered, PACKETS_PER_WINDOW, 'no real client is anywhere near this');

  s.middleware(['one_too_many'], () => { delivered++; });
  assert.strictEqual(delivered, PACKETS_PER_WINDOW, 'over the ceiling a packet is dropped, not handled');
  assert.ok(!s.disconnected, 'one packet over is not a flood');

  for (let i = 0; i < PACKET_FLOOD_DISCONNECT; i++) s.middleware(['still_going'], () => { delivered++; });
  assert.strictEqual(delivered, PACKETS_PER_WINDOW);
  assert.ok(s.disconnected,
    'a client still pushing after everything is refused is a script, and the connection goes');
});

// --- 8. friend events: verified state only, blocks first --------------------

test('friend_request_sent between a blocked pair is refused before the row is even read', async () => {
  __resetRateLimiters();
  const calls = [];
  const restore = mockPool([
    [BLOCK_PAIR, [{ '?column?': 1 }]],
    [/FROM friendships/, [{ '?column?': 1 }]],
  ], calls);
  try {
    const io = fakeIo();
    const s = fakeSocket('friend', { id: 1401, name: 'Friend' }, io);
    registerHandlers(io, s);
    await fire(s, 'friend_request_sent', { toUserId: 1402 });
    assert.ok(!io.emitted.some((e) => e.event === 'friend_request_received'));
    assert.ok(!calls.some((c) => /FROM friendships/.test(c.text)),
      'the block check comes first, so the pending-row lookup never runs');
  } finally { restore(); }
});

test('friend_request_response relays only an outcome the database actually holds', async () => {
  __resetRateLimiters();
  const restore = mockPool([
    [BLOCK_PAIR, []],
    [/FROM friendships/, []],
  ]);
  try {
    const io = fakeIo();
    const s = fakeSocket('liar', { id: 1403, name: 'Liar' }, io);
    registerHandlers(io, s);
    await fire(s, 'friend_request_response', { toUserId: 1404, action: 'accepted' });
    assert.ok(!io.emitted.some((e) => e.event === 'friend_request_responded'),
      'a claimed acceptance with no matching row must not be relayed');
  } finally { restore(); }
});

// --- 9. flock_invite: member-only, canonical ids ----------------------------

test('flock_invite requires membership and canonicalizes every id it touches', async () => {
  __resetRateLimiters();
  let memberRows = [];
  const calls = [];
  const restore = mockPool([
    [/status = 'invited'/, [{ user_id: 42 }]],
    [MEMBERSHIP, () => memberRows],
    [/SELECT id, name, status FROM flocks WHERE id = \$1/, [{ id: 4307, name: 'Trip', status: 'planning' }]],
    [BLOCK_PAIR, []],
    [INVISIBLE, []],
  ], calls);
  try {
    const io = fakeIo();
    const s = fakeSocket('inviter', { id: 1500, name: 'Host' }, io);
    registerHandlers(io, s);

    await fire(s, 'flock_invite', { flockId: 4307, invitedUserIds: [42] });
    assert.deepStrictEqual(errorsOf(s), ["You're no longer in this plan."]);

    memberRows = [{ id: 1 }];
    await fire(s, 'flock_invite', { flockId: '4307', invitedUserIds: [42, 1e20, 0, 'junk'] });
    const invitedParams = calls.find((c) => /status = 'invited'/.test(c.text)).params[1];
    assert.deepStrictEqual(invitedParams, [42],
      '1e20 passes Number.isInteger and 0 names nobody — asId refuses both before Postgres sees them');
    const toast = io.emitted.find((e) => e.event === 'flock_invite_received');
    assert.strictEqual(toast.room, 'user:42');
    assert.strictEqual(toast.payload.flockId, 4307, 'string ids go out as the canonical integer');
    assert.strictEqual(toast.payload.finished, false, 'the event says whether the plan has ended');
    assert.strictEqual(toast.payload.status, undefined, 'and nothing more: an invitee is not yet a member');
    const echo = s.emitted.find((e) => e.event === 'flock_members_invited');
    assert.strictEqual(echo.target, 'flock:4307');
    assert.deepStrictEqual(echo.payload.invitedUserIds, [42], 'only the DB-confirmed list is echoed');
  } finally { restore(); }
});

test('flock_invite relays nothing for a plan that has ended, whatever invited rows it left behind', async () => {
  // A cancelled plan can keep its invited rows. The relay used to vouch for
  // them, and the phone built an open card from the event.
  __resetRateLimiters();
  const restore = mockPool([
    [/status = 'invited'/, [{ user_id: 42 }]],
    [MEMBERSHIP, [{ id: 1 }]],
    [/SELECT id, name, status FROM flocks WHERE id = \$1/, [{ id: 4308, name: 'Trip', status: 'cancelled' }]],
    [BLOCK_PAIR, []],
    [INVISIBLE, []],
  ]);
  try {
    const io = fakeIo();
    const s = fakeSocket('inviter-closed', { id: 1500, name: 'Host' }, io);
    registerHandlers(io, s);
    await fire(s, 'flock_invite', { flockId: 4308, invitedUserIds: [42] });
    assert.strictEqual(io.emitted.filter((e) => e.event === 'flock_invite_received').length, 0,
      'an invite was relayed for a plan that had ended');
    assert.strictEqual(s.emitted.filter((e) => e.event === 'flock_members_invited').length, 0,
      'and nothing was echoed to the room either');
  } finally { restore(); }
});

// --- 10. crowd_update: verified claim on the exact venue, pinned ------------

test('crowd_update refuses an unverified account even with a venue_owner role', async () => {
  __resetRateLimiters();
  const restore = mockPool([
    [/FROM venue_profiles WHERE user_id = \$1/, []],
  ]);
  try {
    const io = fakeIo();
    const s = fakeSocket('poser', { id: 1600, name: 'Poser', role: 'venue_owner' }, io);
    registerHandlers(io, s);
    await fire(s, 'crowd_update', { venue_id: 'ChIJnotMyVenue0001', level: 'packed' });
    assert.deepStrictEqual(errorsOf(s), ['Only the verified owner can update crowd levels']);
    assert.ok(!io.emitted.some((e) => e.event === 'crowd_update'),
      'role is self-assigned at onboarding; only the verified claim on this exact venue authorizes');
  } finally { restore(); }
});
