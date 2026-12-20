// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { clientSocketImports } = require('./helpers/clientSocketImports');

const CLIENT_DIR = path.join(__dirname, '..', '..', 'frontend', 'src');
const SOCKET_SRC = fs.readFileSync(path.join(CLIENT_DIR, 'services', 'socket.js'), 'utf8');
// A suite that reads App.js alone would slice an empty region here and pass on nothing,
// so the sheet is concatenated too.
const APP_SRC = fs.readFileSync(path.join(CLIENT_DIR, 'App.js'), 'utf8')
  + fs.readFileSync(path.join(CLIENT_DIR, 'screens', 'VenueDashboard.js'), 'utf8')
  + fs.readFileSync(path.join(CLIENT_DIR, 'components', 'overlays', 'VenueDetailSheet.js'), 'utf8')
  + fs.readFileSync(path.join(CLIENT_DIR, 'screens', 'CalendarScreen.js'), 'utf8');

// socket.js is ESM with named imports only and only `export function` declarations.
function loadSocketModule({ token = 'tok-a' } = {}) {
  const exported = [...SOCKET_SRC.matchAll(/^export function (\w+)/gm)].map((m) => m[1]);
  assert.ok(exported.includes('connectSocket') && exported.includes('joinFlock'),
    'socket.js no longer declares its exports as `export function` — this loader needs updating');
  const body = SOCKET_SRC
    .replace(/^import[\s\S]*?;$/gm, '')
    .replace(/^export function/gm, 'function');

  const built = [];
  const io = () => {
    const sock = makeFakeSocket();
    built.push(sock);
    return sock;
  };
  let current = token;
  const imports = clientSocketImports({ io, getToken: () => current, BASE_URL: 'http://test.invalid' });
  // eslint-disable-next-line no-new-func
  const factory = new Function(...imports.names,
    `${body}\nreturn { ${exported.join(', ')} };`);
  const api = factory(...imports.values);
  return { api, built, setToken: (t) => { current = t; } };
}

// A stand-in for the socket.io client Socket. `emit` is the outbound channel
// (what the client sends the server); `fire` plays an inbound event.
function makeFakeSocket() {
  const handlers = new Map();
  return {
    connected: false,
    active: false,
    emits: [],
    disposed: false,
    on(event, cb) {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event).add(cb);
      return this;
    },
    off(event, cb) {
      handlers.get(event)?.delete(cb);
      return this;
    },
    removeAllListeners() { handlers.clear(); this.disposed = true; },
    emit(event, payload) { this.emits.push([event, payload]); },
    connect() { this.connected = true; this.fire('connect'); },
    disconnect() { this.connected = false; },
    fire(event, payload) { [...(handlers.get(event) || [])].forEach((cb) => cb(payload)); },
    listenerCount(event) { return (handlers.get(event) || new Set()).size; },
    sent(event) { return this.emits.filter(([e]) => e === event).map(([, p]) => p); },
  };
}

// Bring a freshly built instance up the way socket.io would.
function goOnline(sock) {
  sock.connected = true;
  sock.fire('connect');
}


test('a flock room joined before the handshake finishes is still joined', () => {
  const { api, built } = loadSocketModule();
  api.connectSocket();
  const sock = built[0];

  // The socket exists but has not connected yet — the exact order on a cold start, where
  // the chat effect can run first.
  assert.strictEqual(sock.connected, false);
  api.joinFlock(42);
  assert.deepStrictEqual(sock.sent('join_flock'), [], 'nothing may go out on a socket that is down');

  goOnline(sock);
  assert.deepStrictEqual(sock.sent('join_flock'), [42], 'the pending join must land on connect');
});

test('a reconnect re-emits every room the client believes it is in', () => {
  const { api, built } = loadSocketModule();
  api.connectSocket();
  const sock = built[0];
  goOnline(sock);

  api.joinFlock(7);
  api.joinVenueRoom('ChIJplace');
  // The venue CARD's room, which is not the crowd room above: it carries
  // moderation takedowns of the reviews and promotions on the open card.
  api.joinVenueContentRoom('ChIJplace');
  assert.deepStrictEqual(sock.sent('join_flock'), [7]);
  assert.deepStrictEqual(sock.sent('join_venue'), [{ placeId: 'ChIJplace' }]);
  assert.deepStrictEqual(sock.sent('join_venue_content'), [{ placeId: 'ChIJplace' }]);

  // Tunnel, lift, lock screen. socket.io reconnects the SAME instance, and the
  // server-side socket behind it is new and holds no rooms.
  sock.disconnect();
  goOnline(sock);

  assert.deepStrictEqual(sock.sent('join_flock'), [7, 7],
    'the flock room must be re-entered, or typing indicators and live votes stay silent');
  assert.deepStrictEqual(sock.sent('join_venue'), [{ placeId: 'ChIJplace' }, { placeId: 'ChIJplace' }],
    'the venue sensor feed must be re-entered too');
  assert.deepStrictEqual(sock.sent('join_venue_content'), [{ placeId: 'ChIJplace' }, { placeId: 'ChIJplace' }],
    'a card left open across an outage must be re-entered, or it goes back to showing content a moderator has taken down');
});

// The room set is derived from replayRooms itself rather than listed here, so a FOURTH
// room added to the registry without a replay fails the day it lands.
test('every room the registry records is replayed, and dropped on sign-out', () => {
  const replay = SOCKET_SRC.slice(
    SOCKET_SRC.indexOf('function replayRooms('),
    SOCKET_SRC.indexOf('function clearRooms(')
  );
  const clear = SOCKET_SRC.slice(
    SOCKET_SRC.indexOf('function clearRooms('),
    SOCKET_SRC.indexOf('function dispose(')
  );
  const registries = [...SOCKET_SRC.matchAll(/^const (joined\w+) = new (?:Map|Set)\(\)/gm)].map((m) => m[1]);
  assert.ok(registries.length >= 3,
    `expected the room registries to still be module constants, found ${registries.length}`);
  for (const name of registries) {
    assert.match(replay, new RegExp(`\\b${name}\\.forEach\\(`),
      `${name} records a room the reconnect handler never re-enters, so it goes silent after the first outage`);
    assert.match(clear, new RegExp(`\\b${name}\\.clear\\(\\)`),
      `${name} survives a sign-out, so the next account asks to re-enter the previous one's rooms`);
  }
});

test('the venue card room is left on close, and forgotten even while offline', () => {
  const { api, built } = loadSocketModule();
  api.connectSocket();
  const sock = built[0];
  goOnline(sock);

  api.joinVenueContentRoom('ChIJplace');
  api.leaveVenueContentRoom('ChIJplace');
  assert.deepStrictEqual(sock.sent('leave_venue_content'), [{ placeId: 'ChIJplace' }]);

  // Card closed during an outage: the emit cannot go out, but the intent must
  // still be forgotten, or the reconnect re-subscribes a screen that is gone.
  api.joinVenueContentRoom('ChIJother');
  sock.disconnect();
  api.leaveVenueContentRoom('ChIJother');
  goOnline(sock);
  assert.deepStrictEqual(sock.sent('join_venue_content'), [{ placeId: 'ChIJplace' }, { placeId: 'ChIJother' }],
    'a closed card was re-joined on reconnect');
});

test('the two venue rooms are separate registries, not one', () => {
  // They hold different people and have different lifetimes. Sharing a Set
  // would make closing the card leave the crowd feed, and vice versa.
  const { api, built } = loadSocketModule();
  api.connectSocket();
  const sock = built[0];
  goOnline(sock);

  api.joinVenueRoom('ChIJplace');
  api.joinVenueContentRoom('ChIJplace');
  api.leaveVenueContentRoom('ChIJplace'); // the card closed; the map pin is still selected

  sock.disconnect();
  goOnline(sock);
  assert.deepStrictEqual(sock.sent('join_venue'), [{ placeId: 'ChIJplace' }, { placeId: 'ChIJplace' }],
    'closing the venue card must not silence the live crowd feed');
  assert.deepStrictEqual(sock.sent('join_venue_content'), [{ placeId: 'ChIJplace' }],
    'the card room must stay left');
});

// The App.js half. Without it the room emit in routes/admin.js is addressed at
// a room nobody is in, and the widened takedown is inert.
test('App.js joins the venue content room for exactly the life of the card state', () => {
  const start = APP_SRC.indexOf('const venueDetailPlaceId = ');
  assert.ok(start > 0, 'venueDetailPlaceId not found');
  const region = APP_SRC.slice(start, APP_SRC.indexOf('const [showConnectPanel', start));

  // Same effect that fetches the two lists, so the membership and the state it
  // retracts begin and end together.
  const effect = region.slice(region.indexOf('getPublicReviews('));
  assert.match(effect, /joinVenueContentRoom\(venueDetailPlaceId\)/,
    'nothing joins the room, so the server emits into an empty room');
  // The cleanup may do more than leave (since 2026-10-20 it also drops an
  // events read the card has moved past), but leaving is always part of it.
  assert.match(effect, /return \(\) => (?:leaveVenueContentRoom\(venueDetailPlaceId\)|\{[^}]*leaveVenueContentRoom\(venueDetailPlaceId\);[^}]*\})/,
    'the room outlives the card, so a closed card keeps a subscription it can no longer use');
  assert.ok(effect.indexOf('getPublicPromotions(') < effect.indexOf('joinVenueContentRoom('),
    'the join must sit with the reads it protects');

  // And it is NOT welded to the crowd room, which is a different set of people
  // with a different lifetime (see sockets/handlers.js).
  assert.ok(!/joinVenueRoom\(venueDetailPlaceId\)/.test(region),
    'the card must not join the crowd room; that one belongs to the map sheet');
});

test('a taken-down promotion leaves the viewer\'s card as well as being marked', () => {
  const start = APP_SRC.indexOf("case 'venue_promotion':");
  assert.ok(start > 0, "the venue_promotion branch is gone");
  const branch = codeOnly(APP_SRC.slice(start, APP_SRC.indexOf("case 'venue_event':", start)));

  assert.match(branch, /setModerationHidden\(prev, ev\.contentId, hidden\)/,
    'the owner dashboard must still MARK, because its own read keeps hidden rows');
  assert.match(branch, /setVenueDetailPromos\(prev => dropContentById\(prev, ev\.contentId\)\)/,
    'a viewer with the card open keeps seeing a promotion a moderator took down');
  // Both, unconditionally on identity: neither list holds the other's rows, so
  // there is nothing to branch on and a branch would only be a way to be wrong.
  assert.ok(!/isVenueOwner|venueProfile/.test(branch),
    'this branch must not try to work out who the recipient is');
});

test('the review branch keeps its viewer half, and neither branch touches the dashboard lists', () => {
  const start = APP_SRC.indexOf("case 'venue_review':");
  assert.ok(start > 0);
  const branch = codeOnly(APP_SRC.slice(start, APP_SRC.indexOf('default:', start)));
  assert.match(branch, /setVenueDetailReviews\(prev => dropContentById\(prev, ev\.contentId\)\)/);
  // `reviews` is the owner dashboard's list; dropping a row from it prints
  // "12 reviews" over eleven, because the header stats come from the server.
  assert.ok(!/\bsetReviews\(/.test(branch),
    'the owner dashboard review list must not be dropped from');
});

// The other half of moderating a promotion. A takedown that reaches every open
// card is worth nothing if no open card can file the report that starts it.
test('a public promotion can be reported from the one screen that shows it', () => {
  const list = APP_SRC.slice(
    APP_SRC.indexOf('{venueDetailPromos.map(p => ('),
    APP_SRC.indexOf('{/* Flock Reviews */}')
  );
  assert.match(list, /contentType: 'venue_promotion', contentId: p\.id/,
    'the only public surface showing a promotion has no way to report one');
  assert.match(list, /aria-label="Report promotion"/);

  const moderation = fs.readFileSync(path.join(__dirname, '..', 'routes', 'moderation.js'), 'utf8');
  assert.ok(/VALID_CONTENT_TYPES = \[[^\]]*'venue_promotion'/.test(moderation),
    'the report route refuses the type this button sends');
  assert.match(moderation, /FROM venue_promotions/,
    'the route must derive the owner off the row, since the client sends no user id');
  // The read moved to utils/venueDeals.js on 2026-11-03 (a flock's vote and
  // Birdie read deals through it too); the route still reads through it.
  const dash = fs.readFileSync(path.join(__dirname, '..', 'routes', 'venueDashboard.js'), 'utf8');
  assert.match(dash, /activeDealsForVenues\(\[req\.params\.placeId\]/, '/public-promotions no longer reads the shared deals read');
  const { ONE_VENUE_DEALS_SQL } = require('../utils/venueDeals');
  assert.match(ONE_VENUE_DEALS_SQL, /SELECT p\.id, p\.title/, '/public-promotions must still serve the row id');
  const sheet = fs.readFileSync(path.join(CLIENT_DIR, 'components', 'ModerationSheet.js'), 'utf8');
  assert.match(sheet, /venue_promotion: '/, 'ModerationSheet has no noun for a promotion');
});

test('the stale "author only" claims are gone from both files', () => {
  const dropNote = APP_SRC.slice(
    APP_SRC.lastIndexOf('//', APP_SRC.indexOf('const dropContentById = ')) - 600,
    APP_SRC.indexOf('const dropContentById = ')
  );
  assert.ok(!/tells the AUTHOR only/.test(dropNote),
    'App.js still claims the takedown reaches the author alone');
  assert.ok(/venue_content:/.test(dropNote), 'the note should name the room the event now reaches');

  const removedDoc = SOCKET_SRC.slice(
    SOCKET_SRC.indexOf('* A moderator took a piece of content down'),
    SOCKET_SRC.indexOf('export function onContentRemoved')
  );
  assert.ok(!/venue owner alone for the rest/.test(removedDoc),
    'services/socket.js still claims the audience is the author or the owner alone');
  assert.ok(/venue_content:\{placeId\}/.test(removedDoc));
});

test('the client emits the exact event names sockets/handlers.js listens for', () => {
  const handlers = fs.readFileSync(path.join(__dirname, '..', 'sockets', 'handlers.js'), 'utf8');
  for (const event of ['join_venue_content', 'leave_venue_content']) {
    assert.ok(handlers.includes(`socket.on('${event}'`), `the server does not handle ${event}`);
    assert.ok(SOCKET_SRC.includes(`emit('${event}', { placeId })`),
      `the client does not emit ${event} in the shape the server reads`);
  }
  // And the room those two enter is the one the takedown is addressed to.
  const admin = fs.readFileSync(path.join(__dirname, '..', 'routes', 'admin.js'), 'utf8');
  assert.ok(/emitToVenueContentViewers\(io, audience\.placeId, event, payload\)/.test(admin),
    'routes/admin.js no longer emits into the venue content room');
  assert.ok(handlers.includes('`venue_content:${placeId}`'),
    'the room name changed; the client joins by event name, but this pins the pair together');
});

test('leaving a room stops it being replayed, even while offline', () => {
  const { api, built } = loadSocketModule();
  api.connectSocket();
  const sock = built[0];
  goOnline(sock);

  api.joinFlock(7);
  api.joinVenueRoom('ChIJplace');

  // Close the chat during an outage.
  sock.disconnect();
  api.leaveFlock(7);
  api.leaveVenueRoom('ChIJplace');

  goOnline(sock);
  assert.deepStrictEqual(sock.sent('join_flock'), [7], 'a left room was re-joined on reconnect');
  assert.deepStrictEqual(sock.sent('join_venue'), [{ placeId: 'ChIJplace' }]);
});

test('joining the same flock twice records one room, whatever the id type', () => {
  const { api, built } = loadSocketModule();
  api.connectSocket();
  const sock = built[0];
  goOnline(sock);

  api.joinFlock(7);
  api.joinFlock('7');
  sock.disconnect();
  goOnline(sock);

  // Two live emits (each call is a real user action), but the REPLAY must not
  // multiply: the registry is keyed by String(id).
  const replayed = sock.sent('join_flock').slice(2);
  assert.strictEqual(replayed.length, 1, `a duplicate join was replayed ${replayed.length} times`);
});

test('rooms do not survive a sign-out, but subscriptions do', () => {
  const { api, built } = loadSocketModule();
  api.connectSocket();
  goOnline(built[0]);

  const seen = [];
  api.onNewMessage((m) => seen.push(m));
  api.joinFlock(7);

  api.disconnectSocket();
  api.connectSocket();
  const fresh = built[1];
  goOnline(fresh);

  assert.deepStrictEqual(fresh.sent('join_flock'), [],
    'the next account must not be auto-joined to the previous one\'s flock');
  fresh.fire('new_message', { id: 1 });
  assert.deepStrictEqual(seen, [{ id: 1 }],
    'a component subscription belongs to the component and must outlive the socket');
});

test('an account switch rebuilds the socket and drops the old rooms', () => {
  const { api, built, setToken } = loadSocketModule({ token: 'tok-a' });
  api.connectSocket();
  goOnline(built[0]);
  api.joinFlock(7);

  setToken('tok-b');
  api.connectSocket();
  assert.strictEqual(built.length, 2, 'a different token must build a new socket');
  assert.strictEqual(built[0].disposed, true, 'the previous user\'s socket must be torn down');
  goOnline(built[1]);
  assert.deepStrictEqual(built[1].sent('join_flock'), []);
});


test('onSocketError survives a socket rebuild and an early subscribe', () => {
  const { api, built, setToken } = loadSocketModule({ token: 'tok-a' });

  // Subscribed BEFORE any socket exists — the case a raw sock.on() cannot
  // handle at all, because there is nothing to bind to.
  const errors = [];
  const off = api.onSocketError((d) => errors.push(d?.message));

  api.connectSocket();
  goOnline(built[0]);
  built[0].fire('error', { message: 'Slow down a moment.' });

  setToken('tok-b');
  api.connectSocket();
  goOnline(built[1]);
  built[1].fire('error', { message: 'You can no longer message this user.' });

  assert.deepStrictEqual(errors, ['Slow down a moment.', 'You can no longer message this user.'],
    'a refusal the server worded for a person must reach the app on every instance');

  off();
  built[1].fire('error', { message: 'ignored' });
  assert.strictEqual(errors.length, 2, 'unsubscribe must actually unsubscribe');
});

test('the events App.js used to bind by hand are exported through the registry', () => {
  const { api, built } = loadSocketModule();
  for (const name of ['onSocketError', 'onAvailabilityUpdated', 'onBlockedBy']) {
    assert.strictEqual(typeof api[name], 'function', `${name} must be exported`);
  }
  const pulses = [];
  const blocks = [];
  api.onAvailabilityUpdated((p) => pulses.push(p));
  api.onBlockedBy((p) => blocks.push(p));
  api.connectSocket();
  goOnline(built[0]);
  built[0].fire('availability_updated', { userId: 3, status: 'down' });
  built[0].fire('blocked_by', { userId: 9 });
  assert.deepStrictEqual(pulses, [{ userId: 3, status: 'down' }]);
  assert.deepStrictEqual(blocks, [{ userId: 9 }]);
});

test('App.js binds nothing directly to a raw socket instance', () => {
  // Comment lines are excluded: the fixed sites explain themselves by naming
  // the pattern they no longer use.
  const raw = APP_SRC.split('\n')
    .map((line, i) => [i + 1, line])
    .filter(([, line]) => /\bsock\w*\.(on|off)\(/.test(line))
    .filter(([, line]) => !/^\s*(\/\/|\*|\/\*)/.test(line));
  assert.deepStrictEqual(raw, [],
    'a listener on the object getSocket() returned is lost the moment that object is replaced');
});


test('sendMessage carries text and image together, and reports whether it sent', () => {
  const { api, built } = loadSocketModule();
  api.connectSocket();
  const sock = built[0];

  assert.strictEqual(api.sendMessage(1, 'hi'), false, 'a send on a down socket must report failure');
  assert.deepStrictEqual(sock.sent('send_message'), [], 'and must put nothing on the wire');

  goOnline(sock);
  assert.strictEqual(api.sendMessage(1, 'look at this', { message_type: 'image', image_url: 'data:x' }), true);
  assert.deepStrictEqual(sock.sent('send_message'), [{
    flockId: 1,
    message_text: 'look at this',
    message_type: 'image',
    venue_data: null,
    image_url: 'data:x',
    thumb_url: null,
    reply_to_id: null,
  }], 'a captioned photo must go out as ONE message carrying both');
});

test('sendImageMessage is the same code path and keeps a caption', () => {
  const { api, built } = loadSocketModule();
  api.connectSocket();
  goOnline(built[0]);
  api.sendImageMessage(2, 'data:y', { message_text: 'sunset' });
  assert.deepStrictEqual(built[0].sent('send_message'), [{
    flockId: 2,
    message_text: 'sunset',
    message_type: 'image',
    venue_data: null,
    image_url: 'data:y',
    thumb_url: null,
    reply_to_id: null,
  }]);
});

// Comment lines are dropped before anything below counts a call site or scans for a field
// that should be gone.
function codeOnly(src) {
  return src.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
}

// Assertions below are scoped to a single function so they cannot be satisfied by some
// unrelated corner of a 16,000-line file.
function appFn(name, endsBefore) {
  const start = APP_SRC.indexOf(`const ${name} = useCallback(`);
  assert.ok(start > 0, `${name} not found in App.js`);
  const end = APP_SRC.indexOf(`const ${endsBefore} = `, start);
  assert.ok(end > start,
    `${endsBefore} no longer follows ${name} — this slice needs updating, it is not a real failure`);
  return codeOnly(APP_SRC.slice(start, end));
}

// Every call to `name(...)`, with its argument text, paren-balanced. A regex
// cannot do this: the arguments contain braces, nested calls and ternaries.
function callArgs(src, name) {
  const needle = `${name}(`;
  const out = [];
  for (let i = src.indexOf(needle); i !== -1; i = src.indexOf(needle, i + 1)) {
    let depth = 0;
    let j = i + needle.length - 1;
    for (; j < src.length; j++) {
      if (src[j] === '(') depth += 1;
      else if (src[j] === ')') { depth -= 1; if (depth === 0) break; }
    }
    out.push(src.slice(i + needle.length, j));
  }
  return out;
}

// The leading positional arguments of a call, as written.
function positional(args) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const c of args) {
    if ('([{'.includes(c)) depth += 1;
    else if (')]}'.includes(c)) depth -= 1;
    if (c === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  out.push(cur.trim());
  return out;
}

// The value expression a call's options object gives one key, as written.
function objField(args, key) {
  const m = args.match(new RegExp(`\\b${key}:\\s*([^,}]+)`));
  return m ? m[1].trim() : null;
}

// The payload fields transmitFlockMessage accepts, read off the function itself rather
// than listed here.
const NOT_ATTACHMENTS = new Set(['message_type', 'reply_to']);

function attachmentFields(fnSrc) {
  return [...new Set([...fnSrc.matchAll(/\bopts\.(\w+)/g)].map((m) => m[1]))]
    .filter((f) => !NOT_ATTACHMENTS.has(f));
}

test('App.js sends a flock message with one send per transport, whatever it carries', () => {
  assert.ok(!/sendImageMessage as socketSendImage/.test(APP_SRC),
    'the second emitter is gone; a caption must not depend on which helper the caller picks');

  const fn = appFn('transmitFlockMessage', 'retryFailedMessage');
  const socketSends = callArgs(fn, 'socketSendMessage');
  const restSends = callArgs(fn, 'apiSendMessage');

  assert.strictEqual(socketSends.length, 1,
    `transmitFlockMessage makes ${socketSends.length} socket sends; a second one is a branch, and a branch is where the two drift`);
  assert.strictEqual(restSends.length, 1,
    `transmitFlockMessage makes ${restSends.length} REST sends; the fallback must describe the same message, once`);

  const [socketRoom, socketBody] = positional(socketSends[0]);
  const [restRoom, restBody] = positional(restSends[0]);
  assert.strictEqual(socketRoom, restRoom, 'the two transports must address the same flock');
  assert.strictEqual(socketBody, restBody, 'the two transports must send the same message body');
  assert.doesNotMatch(socketBody, /^['"`]/,
    'the body must be what the caller handed in, not a literal baked into the send');
  assert.strictEqual(objField(socketSends[0], 'message_type'), objField(restSends[0], 'message_type'),
    'the two transports must label the message identically');
  assert.ok(objField(socketSends[0], 'message_type'), 'neither send may go out untyped');

  // Every attachment the function accepts must reach BOTH transports, carrying the same
  // value.
  const attachments = attachmentFields(fn);
  assert.ok(attachments.includes('image_url') && attachments.includes('venue_data'),
    'a photo and a venue card are both attachments on the one send path, not separate send paths');
  for (const field of attachments) {
    const onSocket = objField(socketSends[0], field);
    const onRest = objField(restSends[0], field);
    assert.ok(onSocket, `the socket send drops ${field}`);
    assert.ok(onRest, `the REST fallback drops ${field}`);
    assert.ok(onRest === onSocket || onRest.startsWith(`${onSocket} ||`),
      `the two transports disagree about ${field}: socket sends \`${onSocket}\`, REST sends \`${onRest}\``);
  }
});

test('a shared venue card goes out on the reconciled path, not a copy of it', () => {
  const fn = appFn('shareVenueToChat', 'shareImageToChat');

  assert.ok(/transmitFlockMessage\(/.test(fn) && /venue_data:/.test(fn),
    'the card must be handed to transmitFlockMessage with its venue_data');

  for (const owned of ['socketSendMessage(', 'apiSendMessage(', 'addMessageToFlock(', 'pendingEchoRef']) {
    assert.ok(!fn.includes(owned),
      `shareVenueToChat hand-rolls ${owned} again — a second send path is how the card lost id reconciliation and tap-to-retry`);
  }
});

test('tap-to-retry re-sends everything the failed bubble was carrying', () => {
  const retry = appFn('retryFailedMessage', 'sendChatMessage');
  const attachments = attachmentFields(appFn('transmitFlockMessage', 'retryFailedMessage'));

  assert.ok(/transmitFlockMessage\(/.test(retry), 'a retry must go back through the one send path');
  for (const field of attachments) {
    assert.match(retry, new RegExp(`\\b${field}:`),
      `a retry drops ${field}, so retrying downgrades the message into something the user never sent`);
  }
});

test('the photo composer sends whatever caption is typed', () => {
  const share = APP_SRC.slice(APP_SRC.indexOf('const shareImageToChat'));
  assert.ok(!/transmitFlockMessage\(flockId, '',/.test(share.slice(0, 1200)),
    'the caption was hardcoded empty, so the transport fix would be unreachable');
  assert.ok(/transmitFlockMessage\(flockId, caption,/.test(share.slice(0, 1200)));
});


test('the batch crowd payload forwards each venue\'s own utcOffsetMinutes', () => {
  const start = APP_SRC.indexOf('const batchPayload');
  assert.ok(start > 0, 'batchPayload not found');
  const payload = APP_SRC.slice(start, start + 500);
  assert.ok(/utcOffsetMinutes:/.test(payload),
    'without the venue offset every row in the list is scored on the viewer\'s clock');
  assert.ok(!/utcOffsetMinutes: undefined/.test(payload),
    'the field must be forwarded or null, never undefined');
  // The server whitelists it, so null is the safe absent value and the fallback behaviour
  // is unchanged.
  const route = fs.readFileSync(path.join(__dirname, '..', 'routes', 'crowd.js'), 'utf8');
  assert.match(route,
    /utcOffsetMinutes: intInRange\(\s*v\?\.utcOffsetMinutes,\s*crowdEngine\.MIN_UTC_OFFSET_MINUTES,\s*crowdEngine\.MAX_UTC_OFFSET_MINUTES\s*\)/,
    '/api/crowd/batch must keep validating the client-supplied offset, bounded to a real one');
  const engine = fs.readFileSync(path.join(__dirname, '..', 'services', 'crowdEngine.js'), 'utf8');
  assert.match(engine, /if \(Number\.isNaN\(shifted\.getTime\(\)\)\) return null;/,
    'venueLocalNow must refuse a shift that lands outside the date range rather than reporting NaN as an hour');
});


// The whole VenueDashboard body, so these assertions cannot be satisfied by some
// unrelated part of App.js.
const dashboard = fs.readFileSync(
  path.join(CLIENT_DIR, 'screens', 'VenueDashboard.js'),
  'utf8'
);

test('deleting a promotion or an event reports the server refusal', () => {
  for (const [name, api] of [['deletePromo', 'deleteVenuePromotion'], ['deleteEvent', 'deleteVenueEvent']]) {
    const start = dashboard.indexOf(`const ${name} = `);
    assert.ok(start > 0, `${name} not found`);
    // Bounded on the handler's own closing line rather than a byte count.
    const after = dashboard.slice(start);
    const close = after.indexOf(['', '    };'].join('\n'));
    const fn = close === -1 ? after.slice(0, 1200) : after.slice(0, close);
    assert.ok(new RegExp(`await ${api}\\(`).test(fn));
    // userMessage(e, ...) reports the refusal too: the server's sentence when
    // it wrote one for people, the handler's own copy otherwise.
    assert.ok(/showToast\((?:e\?\.message \|\||userMessage\(e,)/.test(fn),
      `${name} still swallows the refusal — the trash icon does nothing at all when the server says no`);
    assert.ok(!/console\.error/.test(fn),
      `${name} must not log the refusal instead of showing it`);
  }
});

test('a refused promotion or event save keeps the form open instead of faking success', () => {
  for (const modal of ['PromoModal', 'EventModal']) {
    const start = dashboard.indexOf(`<${modal}`);
    assert.ok(start > 0, `${modal} not found`);
    const end = dashboard.indexOf('/>', dashboard.indexOf('onSave=', start));
    assert.ok(end > start, `${modal} has no closing tag after its onSave`);
    const block = dashboard.slice(start, end);
    assert.ok(/showToast\((?:e\?\.message \|\||userMessage\(e,)/.test(block), `${modal} save swallows the refusal`);
    assert.ok(/catch \(e\) \{[\s\S]*?return;/.test(block),
      `${modal} closes on failure, so a rejected save looks identical to a successful one`);
  }
});

test('the dashboard renders no counter that nothing in the repo ever increments', () => {
  assert.ok(!/promo\.claims/.test(APP_SRC),
    'venue_promotions.claims is never written anywhere, so the number was permanently 0');
  assert.ok(!/event\.rsvps/.test(APP_SRC),
    'venue_events.rsvps is never written anywhere, and no RSVP flow for venue events exists');
  assert.ok(/promo\.views/.test(APP_SRC), 'views is real and must stay');

  // The claim above, verified rather than asserted: exactly one of the three
  // columns is incremented by the backend.
  const backend = ['routes', 'services', 'sockets']
    .flatMap((dir) => fs.readdirSync(path.join(__dirname, '..', dir)).map((f) => path.join(__dirname, '..', dir, f)))
    .filter((f) => f.endsWith('.js'))
    .map((f) => fs.readFileSync(f, 'utf8'))
    .join('\n');
  assert.ok(/SET views = views \+ 1/.test(backend), 'views must still be counted server-side');
  assert.ok(!/\bclaims\s*=\s*claims\s*\+/.test(backend), 'if claims is now counted, put the display back');
  assert.ok(!/\brsvps\s*=\s*rsvps\s*\+/.test(backend), 'if venue-event RSVPs are now counted, put the display back');
});

test('no flock field is read from a column that does not exist', () => {
  // App.js mapped `venuePriceLevel: f.venue_price_level` off GET /api/flocks.
  assert.ok(!/f\.venue_price_level\b/.test(codeOnly(APP_SRC)),
    'flocks.venue_price_level does not exist; reading it back is a value the user can never actually keep');

  const schema = ['database/schema.sql']
    .concat(fs.readdirSync(path.join(__dirname, '..', 'migrations')).map((f) => `migrations/${f}`))
    .map((rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8'))
    .join('\n');
  assert.ok(!/\bvenue_price_level\b(?!_selected)/.test(schema),
    'the column now exists — put the mapping back, and persist it on the venue save route too');
});

test('the hardcoded "This Week" calendar is gone', () => {
  assert.ok(!/\[19, 20, 21, 22, 23, 24, 25\]/.test(APP_SRC),
    'a seven-cell calendar of literal dates with fixed event dots is a mockup, not data');
});


test('sending a flock message releases the typing throttle', () => {
  const start = APP_SRC.indexOf('const sendChatMessage');
  assert.ok(start > 0);
  const fn = APP_SRC.slice(start, start + 1400);
  assert.ok(/typingActiveRef\.current = false;/.test(fn),
    'the latch stayed true after a send, so the sender never showed as typing again');
});
