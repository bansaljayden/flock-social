const jwt = require('jsonwebtoken');
const pool = require('../config/database');
const { stripHtml } = require('../utils/sanitize');
// imageRejectionMessage, NOT IMAGE_REJECTED_MESSAGE. utils/moderation.js
// documents the function as the thing call sites are supposed to use, and it is
// the only one that can tell the two refusals apart: an image refused for being
// ANIMATED is a policy decision ("try a still photo"), not a safety verdict.
// Both send paths here reached past it for the constant, so a user whose sunset
// GIF was refused was told it had failed a safety check, which is both wrong and
// unactionable. It matters more now that the client shows these strings as a
// toast instead of console.warn-ing them (App.js, the 'error' listener).
const { moderateText, moderateChatText, moderateVenueText, TEXT_REJECTED_MESSAGE, VENUE_REJECTED_MESSAGE: VENUE_TEXT_REJECTED_MESSAGE, moderateImage, imageRejectionMessage } = require('../utils/moderation');
const { sanitizeVenueData, safeVenuePhotoUrl } = require('../utils/venuePayload');
// EXIF/XMP/IPTC removal for the bytes that actually get stored. See the header
// of utils/imageMetadata.js: a chat photo taken on a phone carries a GPS fix,
// and this app stores every chat photo inline and re-serves it to somebody else.
const { stripDataUrlMetadata } = require('../utils/imageMetadata');
const VENUE_REJECTED_MESSAGE = "That venue card couldn't be shared.";
const {
  isBlockedBetween, isBlockedOrBannedBetween, isBlockedBetweenCached, getInvisibleUserIds,
} = require('../utils/blocks');
// The vote tally is routes/venues.js's, not a copy of it. See the note at
// vote_venue below.
const { collectVoteRows, tailorVotes, voteDealsFor, votingClosedReason, VOTE_PLAN_LOCK_SQL, notifyHostVotesIn } = require('../routes/venues');
const { isPlaceIdShaped, isKnownVenue } = require('../utils/places');
const { SYSTEM_KINDS, writeSystemMessage } = require('../utils/systemMessages');
const {
  hasDmRelationship,
  hasDmRelationshipCached,
  invalidateDmRelationshipCache,
  NOT_CONNECTED_MESSAGE,
} = require('../utils/relationships');
// Who may put an account on a plan (migration 133). The flock_invite relay
// names its sender as the inviter, so it asks the rule the REST invite doors
// ask, with the invitee's users row as `iu` and the sender as $3.
const { acceptsInvitesFromSql } = require('../utils/invitesAndSuggestions');
const INVITE_RELAY_OPEN_SQL = acceptsInvitesFromSql('iu', '$3');
// isUserOnline is the DELIVERY signal and nothing else: a socket sitting in
// `user:{id}` means the emit went out over an open connection, which is what
// "Delivered" claims. pushHelper's own comment above that function is the
// reason it may not be borrowed for the OPENED half — presence is not
// attention, and a laptop tab left open would otherwise report a person as
// reading their messages for as long as the tab lived.
const { pushIfOfflineDebounced, isUserOnline } = require('../services/pushHelper');
// The sender's own capped photo, for friend_request_received below, which
// routes/friends.js sends with the same three fields.
const { ownAvatar } = require('../utils/ownAvatar');
// Round 17: the session revalidator re-verifies the handshake token, so it must
// accept the same (and only the same) algorithms the handshake did. Without the
// pin, a future change to how JWT_SECRET is loaded (a PEM/KeyObject) could
// silently widen the accepted set to the asymmetric family here while the
// handshake still refused it. Single source of truth in middleware/auth.js.
const { TOKEN_ALGORITHMS, tokenVersionOf } = require('../middleware/auth');

// Track which users are in which rooms for presence.
// Keyed by the CANONICAL room id (String(flockId)), because the client picks
// the type: emitting join_flock with 5 and again with "5" joins one Socket.io
// room (`flock:5`) but used to create two presence entries, so leaving/
// disconnecting announced the same person twice and one entry could outlive
// the other. Round 23: join_flock now normalizes the id with asId before
// anything touches it, so the id stored per entry (and echoed in every
// presence payload) is the canonical INTEGER — the same shape vote_venue's
// round 16 note established App.js compares with === against the id the REST
// API serves. The old rule ("keep the raw id the client sent") only worked for
// clients that already sent the integer; any other spelling produced an event
// every client silently discarded, plus a phantom room name and presence key.
const roomUsers = new Map(); // String(flockId) -> Map(socketId -> { socketId, userId, name, flockId })

// ---------------------------------------------------------------------------
// Chat photo ceiling — ONE number, both transports
// ---------------------------------------------------------------------------
// A chat photo travels inside the message body as a base64 data: URL, over
// whichever transport is up, and is stored verbatim in messages.image_url /
// direct_messages.image_url. Until now neither transport put a number on it:
//
//   * the socket's only ceiling was Socket.IO's 8MB maxHttpBufferSize, which is
//     a frame-size safety valve, not a product decision. It let a ~5.9MB data
//     URL into a TEXT column that is then re-sent to every member on every
//     history page load, and again to every recipient on the live fan-out;
//   * REST's only ceiling was `express.json({ limit: '1mb' })`, an unrelated
//     global that happens to sit in front of the route. Neither number was
//     chosen with the other in mind, so the fallback transport was ~8x narrower
//     than the primary one — and the fallback is the one that comes out when
//     the network is already bad, which is exactly when a big photo hurts.
//
// So: one explicit ceiling, enforced here and used to size the REST body limit
// in server.js (which imports this constant), and both transports now accept
// exactly the same photo. 1MiB of data URL is ~768KB of image after base64's
// 4/3 inflation. The client resizes to at most 700KiB before sending
// (CHAT_IMAGE_MAX_CHARS in App.js), so nothing a current client can produce is
// refused, and there is ~46% of headroom for the client to be retuned without
// needing a backend deploy. It also lines up with the rest of the app's image
// paths: stories cap a data URL at 700KiB, avatars at ~400KB.
const CHAT_IMAGE_MAX_BYTES = 1024 * 1024;
// The chat-photo thumbnail's own ceiling. See the block comment in
// routes/messages.js (readImageThumb there is this rule's REST twin): the
// thumb is client-derived, moderated like the image, and DROPPED on any
// failure rather than ever costing the message.
const THUMB_MAX_BYTES = 96 * 1024;
function readImageThumb(value) {
  if (typeof value !== 'string') return null;
  if (!/^data:image\//.test(value)) return null;
  if (Buffer.byteLength(value, 'utf8') > THUMB_MAX_BYTES) return null;
  return value;
}

// Wording for the refusals below. These strings are shown to the user verbatim
// (App.js toasts the server's 'error' channel), and both send paths must use
// the SAME one for the same condition — a divergence here reads to the user as
// two different products.
const IMAGE_TOO_LARGE_MESSAGE = 'That photo is too large to send. Try a smaller one.';
const IMAGE_FORMAT_MESSAGE = 'Unsupported image format';
// Matches routes/messages.js's EMPTY_MESSAGE exactly, for the same reason.
const EMPTY_MESSAGE = 'Message is required';
const MESSAGE_TOO_LONG_MESSAGE = 'Message too long (max 5000 characters)';

// The one gate both send paths use for an inbound image. Returns null when
// there is no image, or { ok } / { ok: false, message } otherwise.
//
// `typeof image_url === 'string'` is load-bearing, not decoration: the regex
// test coerces, so `['data:image/png;base64,AAAA']` passed the old check as a
// string, then went to Buffer.byteLength (a TypeError) and to pg as an array
// literal. Same shape class the REST twin closes with scalarOnly().
function checkInboundImage(image_url) {
  if (image_url === undefined || image_url === null || image_url === '') return null;
  if (typeof image_url !== 'string'
      || !/^data:image\/(png|jpe?g|gif|webp);base64,/.test(image_url)) {
    return { ok: false, message: IMAGE_FORMAT_MESSAGE };
  }
  // Byte length, not .length: the prefix and the base64 body are ASCII, so the
  // two agree today, but what the body limit in server.js counts is bytes.
  if (Buffer.byteLength(image_url, 'utf8') > CHAT_IMAGE_MAX_BYTES) {
    return { ok: false, message: IMAGE_TOO_LARGE_MESSAGE };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// The stored MIME comes from the bytes, not from the sender
// ---------------------------------------------------------------------------
// checkInboundImage's allowlist reads the DECLARED type off the front of the
// data: URL, and until now that declaration was stored verbatim in
// messages.image_url / direct_messages.image_url (and in stories.image_url via
// the REST route), even when the bytes behind it are a different format
// entirely. Nothing about SAFETY hangs on the declaration — browsers pick a
// decoder by sniffing the payload, which is exactly why the byte-level frame
// gate in utils/moderation.js is the real control and says so ("The declared
// type gates nothing; only the bytes do") — but a stored type the stored bytes
// contradict is a lie in the database: any future consumer that trusts it (an
// export, a Content-Type header on some future download path, a human reading
// a row) inherits the sender's claim instead of the file's. The avatar path
// already refuses to store the client's word for it (routes/users.js types the
// file from full magic numbers and builds the data URL from that answer);
// these are the SAME full signatures, deliberately, so the two byte-typers in
// this repo cannot reach different conclusions about the same bytes — the
// truncated-signature seam routes/users.js round 19 closed must not reopen
// here. Signatures are spelled as bytes, not strings, for the same reason
// routes/users.js spells them that way.
//
// Bytes that match NO signature keep the declared prefix ON PURPOSE. This is a
// re-typer, not a second gate: whether such a payload is stored at all is
// moderateImage's decision (fail-closed wherever it matters), and a refusal
// added here would invent a new rejection on paths whose accept/reject
// behaviour __tests__/chatTransportParity.test.js and
// __tests__/imageRouteParity.test.js pin exactly. Frame counting stays in
// utils/moderation.js; this types the container and nothing else.
const IMAGE_BYTE_SIGNATURES = {
  jpeg: [Buffer.from([0xff, 0xd8, 0xff])],
  png:  [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
  gif:  [
    Buffer.from([0x47, 0x49, 0x46, 0x38, 0x37, 0x61]),  // GIF, version 87a
    Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]),  // GIF, version 89a
  ],
  // 'RIFF' alone is a container header, not an image one: WAV and AVI open the
  // same four bytes. The 'WEBP' form type at offset 8 is what makes it an image.
  webp: [Buffer.from([0x52, 0x49, 0x46, 0x46])],
};

const SNIFFED_MIME = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
};

function sniffImageFormat(bytes) {
  for (const [format, sigs] of Object.entries(IMAGE_BYTE_SIGNATURES)) {
    for (const sig of sigs) {
      if (bytes.length < sig.length || !bytes.subarray(0, sig.length).equals(sig)) continue;
      if (format === 'webp' && bytes.toString('latin1', 8, 12) !== 'WEBP') continue;
      return format;
    }
  }
  return null;
}

// Rewrites a data: URL's declared MIME to the sniffed one. The base64 payload
// is untouched — only the prefix moves — so the bytes that were screened are
// exactly the bytes that are stored. Anything that is not a data: URL string
// comes back unchanged: every caller runs its format gate first, so this only
// ever re-types values that gate already admitted.
function restampImageMime(imageUrl) {
  if (typeof imageUrl !== 'string') return imageUrl;
  const comma = imageUrl.indexOf(',');
  if (comma < 0) return imageUrl;
  // 64 base64 characters decode to 48 bytes; the longest signature test above
  // needs 12. ASCII whitespace is stripped from the WHOLE payload before the
  // head is taken, not left for Buffer.from to skip inside a fixed window.
  // The WHATWG data: URL decoder ignores whitespace anywhere in the payload
  // (imageToBlob in utils/moderation.js strips it before its canonical check
  // for exactly that reason), so a payload front-padded with 64+ spaces still
  // decodes and renders as an image — but a fixed 64-character window read
  // nothing except the padding, sniffed zero bytes, and waved the sender's
  // claimed MIME through. The bytes this types are the bytes a browser will
  // actually decode. One O(n) pass over a <=1MiB string, once per image send;
  // moderateImage runs the identical strip on the same payload anyway.
  const head = Buffer.from(
    imageUrl.slice(comma + 1).replace(/\s+/g, '').slice(0, 64),
    'base64'
  );
  const format = sniffImageFormat(head);
  const mime = format && SNIFFED_MIME[format];
  if (!mime) return imageUrl;
  return `data:${mime};base64,${imageUrl.slice(comma + 1)}`;
}

// What every image write path stores. Two steps, and the ORDER is the whole
// point: restampImageMime decides what the file IS from its bytes, and the
// stripper needs that answer to be about the same bytes it is walking, so the
// re-type runs first and the strip runs on its output.
//
// Why this is a separate function rather than more work inside restampImageMime:
// that one is a pure re-typer, and its contract ("the payload is byte-for-byte
// untouched, only the prefix moves") is asserted directly by
// __tests__/imageTrust.test.js. That is the right contract for a byte-typer to
// have. Removing metadata is a different job with a different failure mode, so
// it gets its own function and the call sites compose them here, once, instead
// of four times.
//
// Moderation runs BEFORE this, on the bytes the sender actually sent, and that
// is deliberate: what gets screened should be what was uploaded, and stripping
// only ever removes metadata segments, never pixels, so nothing can hide behind
// it. The stored bytes are a subset of the screened ones.
function sanitizeStoredImage(imageUrl) {
  return stripDataUrlMetadata(restampImageMime(imageUrl));
}

// Drop one socket's presence from one flock, cleaning up the empty room entry.
function forgetPresence(flockKey, socketId) {
  const key = String(flockKey);
  const users = roomUsers.get(key);
  if (!users) return;
  users.delete(socketId);
  if (users.size === 0) roomUsers.delete(key);
}

// Tell the client why it is being cut off, then cut it off. `disconnect(true)`
// closes the underlying connection so the client must re-handshake — which is
// what re-runs authenticateSocket.
function revokeSession(socket, reason) {
  try { socket.emit('session_revoked', { reason }); } catch (_) { /* already gone */ }
  try { socket.disconnect(true); } catch (_) { /* already gone */ }
}

// Per-socket AND per-user token buckets for mutating events.
//
// (audit 2026-08-12): Express rate limits stop at the handshake — after that a
// single connection could flood the database and push infrastructure without
// any ceiling.
//
// (audit 2026-08-14): the per-socket bucket was the ONLY ceiling, and a socket
// id is free. Nothing caps how many sockets one account holds at once (the
// handshake limiter in server.js counts new connections per IP, not concurrent
// ones per user), and every new socket id starts an empty bucket — so N
// parallel sockets bought N times the write rate, and a deliberate
// disconnect/reconnect reset the counters early. Both ceilings now apply: a
// burst is capped per connection, and the ACCOUNT is capped across every
// connection it holds, from any number of IPs.
const socketBuckets = new Map(); // socket.id -> Map(event -> {count, resetAt})
const userBuckets = new Map();   // userId    -> Map(event -> {count, resetAt})

// A user's aggregate allowance is deliberately wider than one socket's, so a
// phone plus an open laptop tab both behave normally — but twenty do not.
const USER_LIMIT_MULTIPLIER = 2;

function takeToken(store, key, event, limit, windowMs) {
  let events = store.get(key);
  if (!events) { events = new Map(); store.set(key, events); }
  const now = Date.now();
  let b = events.get(event);
  if (!b || now >= b.resetAt) { b = { count: 0, resetAt: now + windowMs }; events.set(event, b); }
  b.count++;
  return b.count <= limit;
}

function allowEvent(socket, event, limit, windowMs) {
  // Both counters must be charged, so `&&` short-circuiting is not allowed.
  const perSocket = takeToken(socketBuckets, socket.id, event, limit, windowMs);
  const userId = socket.user?.id;
  const perUser = userId == null
    ? true
    : takeToken(userBuckets, userId, event, limit * USER_LIMIT_MULTIPLIER, windowMs);
  return perSocket && perUser;
}

// --- Global per-socket packet ceiling --------------------------------------
//
// allowEvent's buckets are keyed on the EVENT NAME, which leaves two ways past
// them, and both are free:
//
//   * SPREAD. The per-name budgets are independent, so a client that cycles
//     through the handler list rather than hammering one name is charged
//     nothing extra: the ceilings above add up to roughly 500 packets per ten
//     seconds per socket before a single one is refused, and each of those
//     packets can be a database query.
//   * UNKNOWN NAMES. A packet for an event nobody registered is not metered at
//     all, because the meter lives inside the handlers. It still costs a frame
//     read, a decode of up to maxHttpBufferSize (8MB, server.js) and an
//     adapter dispatch, and nothing anywhere ever refuses one.
//
// So one ceiling over EVERY inbound packet, in front of the per-event ones.
// Socket.io's `socket.use` runs for every event the client sends, before the
// listener, and dropping the packet is a matter of not calling next().
//
// 300 per ten seconds is far above any real client. The busiest thing a phone
// does is a typing indicator and App.js debounces those, while 300 is well
// under the sum of the per-event budgets, which is the number that made the
// spread bypass worth anything.
const PACKETS_PER_WINDOW = 300;
const PACKET_WINDOW_MS = 10_000;

// A client that keeps pushing after everything is being dropped is a script,
// not a bug, so the connection goes. It is dropped WITHOUT `session_revoked`:
// that event means "your credentials stopped being valid" and App.js signs the
// user out on it, which is the wrong answer for a rate limit. A plain
// disconnect leaves the client free to reconnect, where the per-IP handshake
// limiter in server.js is the next ceiling.
const PACKET_FLOOD_DISCONNECT = PACKETS_PER_WINDOW * 3;

function allowPacket(socket) {
  if (allowEvent(socket, '__packet', PACKETS_PER_WINDOW, PACKET_WINDOW_MS)) return true;
  // Charged only for packets the ceiling above already refused, so this counts
  // how hard the client is pushing AFTER being told no.
  if (!allowEvent(socket, '__packet_refused', PACKET_FLOOD_DISCONNECT, PACKET_WINDOW_MS)) {
    try { socket.disconnect(true); } catch (_) { /* already gone */ }
  }
  return false;
}

// Concurrent connections per account. Without this a single account could hold
// hundreds of live sockets: every `io.to('user:X').emit(...)` then fans out
// hundreds of copies (server-side amplification of every message, vote and
// location update aimed at that user) and each socket carries its own rate
// bucket. Oldest sockets are evicted rather than refusing the new one, so a
// user's current device always wins over stale tabs.
const MAX_SOCKETS_PER_USER = 8;
const userSockets = new Map(); // userId -> Set<socketId> (insertion ordered)

function trackUserSocket(io, socket) {
  const userId = socket.user?.id;
  if (userId == null) return [];
  let set = userSockets.get(userId);
  if (!set) { set = new Set(); userSockets.set(userId, set); }
  set.add(socket.id);
  const evicted = [];
  while (set.size > MAX_SOCKETS_PER_USER) {
    const oldest = set.values().next().value;
    set.delete(oldest);
    evicted.push(oldest);
    try { io?.sockets?.sockets?.get?.(oldest)?.disconnect?.(true); } catch (_) { /* already gone */ }
  }
  return evicted;
}

// A SAVED NAME OR PHOTO REACHES THE ACCOUNT'S OPEN CONNECTIONS AT ONCE.
//
// Every handler speaks from `socket.user`, a snapshot taken at the handshake
// and refreshed by the session re-check (revalidateSession), which runs once
// a minute. So for up to a minute after somebody saved a new name, each
// message they sent still went out, and was drawn on everybody else's screen,
// under the old one, and their new photo likewise. The routes that write
// those two columns (routes/users.js) call this with what they wrote.
//
// Mutated in place, as the re-check does and for its reason: registerHandlers
// closes over the object once. Only these two fields, and only when the
// caller names them, so `{ profile_image_url: null }` clears a photo and an
// absent key leaves the field alone. Returns how many connections it reached.
function refreshLiveIdentity(io, userId, fields) {
  const patch = {};
  if (fields && typeof fields.name === 'string' && fields.name) patch.name = fields.name;
  if (fields && Object.prototype.hasOwnProperty.call(fields, 'profile_image_url')) {
    patch.profile_image_url = fields.profile_image_url == null ? null : fields.profile_image_url;
  }
  if (Object.keys(patch).length === 0) return 0;
  const set = userSockets.get(userId) || userSockets.get(Number(userId));
  if (!set) return 0;
  let reached = 0;
  for (const socketId of set) {
    let live;
    try { live = io?.sockets?.sockets?.get?.(socketId); } catch (_) { live = null; }
    if (live && live.user && Number(live.user.id) === Number(userId)) {
      Object.assign(live.user, patch);
      reached += 1;
    }
  }
  return reached;
}

function clearBuckets(socket) {
  const socketId = typeof socket === 'string' ? socket : socket?.id;
  socketBuckets.delete(socketId);
  const userId = typeof socket === 'string' ? null : socket?.user?.id;
  if (userId == null) return;
  const set = userSockets.get(userId);
  if (set) {
    set.delete(socketId);
    if (set.size === 0) userSockets.delete(userId);
  }
  // The per-user bucket deliberately OUTLIVES the account's last connection.
  // Dropping it here would restore the exact bypass this exists to close:
  // disconnect everything, reconnect, spend the allowance again. It expires on
  // its own when its window rolls over (takeToken), and the sweep below keeps
  // the map from growing with every user the process has ever seen.
  if (userBuckets.size > 5000) {
    const now = Date.now();
    for (const [key, events] of userBuckets) {
      let live = false;
      for (const b of events.values()) { if (now < b.resetAt) { live = true; break; } }
      if (!live) userBuckets.delete(key);
    }
  }
}

// --- One-shot relay ceiling ------------------------------------------------
//
// For events that announce a state TRANSITION rather than carry new content
// (friend request sent / answered). Re-emitting one of these is pure noise in
// the recipient's client, and it is free to do, so "the row exists" was not a
// sufficient gate — see the note above the friend handlers.
//
// Process-global and keyed by the pair, not by socket: a socket id costs
// nothing, so a per-connection map would be reset by a reconnect.
const NOTIFY_ONCE_MS = 10 * 60 * 1000;
const RELAY_MAX_ENTRIES = 20000;
const relayedNotifications = new Map(); // "kind|from|to" -> last delivery ms

// How many DISTINCT relay targets one ACCOUNT may open in a NOTIFY_ONCE_MS
// window. Round 18: the global cap below is a fail-safe whose failure mode is
// global — once the map is full of live entries, alreadyRelayed refuses
// EVERYONE, so nobody's friend-request toast is delivered until the entries
// age out. Nothing stopped one account from filling all 20000 slots on its own:
// the event budget is 40/10s per account and each new (kind, from, to) key
// costs one slot, so ~85 minutes of one script bought a rolling ten-minute
// outage of the feature for the whole product. Bounding occupancy per account
// puts that out of reach of a single actor and leaves the global cap as what it
// was meant to be — a last resort, not the mechanism.
//
// 60 is far above any human: it is sixty different people friend-requested or
// answered inside ten minutes. It rides on the same per-user bucket store as
// the event limits, so it expires on its own and is swept by clearBuckets.
const RELAY_NEW_KEYS_PER_USER = 60;

function alreadyRelayed(key, actorId) {
  const now = Date.now();
  const last = relayedNotifications.get(key);
  if (last && now - last < NOTIFY_ONCE_MS) return true;
  // Charged only for a key that is about to be CREATED, so the ordinary
  // suppressed re-emit above (the flood case) never touches this budget.
  if (actorId != null
      && !takeToken(userBuckets, actorId, 'relay_new_key', RELAY_NEW_KEYS_PER_USER, NOTIFY_ONCE_MS)) {
    return true;
  }
  if (relayedNotifications.size > RELAY_MAX_ENTRIES) {
    for (const [k, ts] of relayedNotifications) {
      if (now - ts >= NOTIFY_ONCE_MS) relayedNotifications.delete(k);
    }
    // Every entry still live means the map is full of genuine recent pairs.
    // Refusing is the safe direction: a missed toast beats unbounded growth,
    // and the REST notification row is the durable record either way.
    if (relayedNotifications.size > RELAY_MAX_ENTRIES) return true;
  }
  relayedNotifications.set(key, now);
  return false;
}

// HOW MANY OF THIS ACCOUNT'S SOCKETS ARE SHARING THEIR LOCATION WITH A PEER.
//
// dm_member_stopped_sharing is an ACCOUNT-level event: the recipient holds one
// pin per user and clears it on the first stop they hear. The peers a share is
// running for are tracked per socket inside registerHandlers (a socket may
// only ever withdraw what it added), but the stop itself has to wait for the
// account's LAST sharing socket to go. Without that, a phone dropping to the
// background told the peer that this user had stopped while the same user's
// laptop was still sending a position every ten seconds, and the likelier
// single-phone case was worse: a network drop, a reconnect that carries on
// sharing on the new socket, and then the dead socket's ping timeout firing a
// disconnect that wiped the pin the live session was feeding.
//
// Keyed by the pair. Counted rather than set, because the pair can be live on
// several sockets at once. The count moves once per socket, never per position
// tick, so an entry is released exactly as many times as it was taken.
const dmShareCounts = new Map(); // "actorId:receiverId" -> sockets currently sharing

function dmShareBegan(actorId, receiverId) {
  const key = `${actorId}:${receiverId}`;
  dmShareCounts.set(key, (dmShareCounts.get(key) || 0) + 1);
}

// True when this was the account's last sharing socket for the pair, which is
// the moment the peer may be told the share is over.
function dmShareEnded(actorId, receiverId) {
  const key = `${actorId}:${receiverId}`;
  const left = (dmShareCounts.get(key) || 0) - 1;
  if (left > 0) { dmShareCounts.set(key, left); return false; }
  dmShareCounts.delete(key);
  return true;
}

function dmShareLive(actorId, receiverId) {
  return dmShareCounts.has(`${actorId}:${receiverId}`);
}

// WHO IS HOLDING A FLOCK MEMBER'S PIN.
//
// A flock pin reaches people through update_location's per-member fan-out,
// and the app takes it off a map ONLY when member_stopped_sharing arrives
// (App.js writes location_update into flockMemberLocations and deletes the
// entry on the stop; a block, a departure and a deleted plan do not touch
// it). So the stop has to reach everyone the PIN reached, and that is not the
// same set of people as the fan-out at the moment the share ends. A block or a
// departure mid-share takes somebody out of the fan-out while they are still
// holding the last position they were sent. Filtering the stop by the blocks
// in force at the end skipped exactly that person, and they kept the other
// person's last coordinates on their map for the rest of the session.
//
// So the server remembers who it handed each pin to: flockId -> sharerId ->
// the members the latest tick went to. Every tick replaces that set with its
// own audience and tells anyone who fell out of it that the share ended for
// them, so a block made mid-share takes the pin off the other map on the
// sharer's next tick rather than whenever they stop. Every way a share ends
// (the stop, the disconnect, the sharer leaving the plan, the plan being
// deleted) tells whoever is left in it. The stop carries an id and a flock
// and no position, and it only ever goes to somebody who was already shown
// that position. Somebody blocked BEFORE the share began never held the pin,
// is not in the set, and is not told when it ends (round 17's rule for this
// event still holds for them).
//
// Process memory, the way dmShareCounts is, which is right while this runs as
// one instance on the in-memory Socket.io adapter. What a restart forgets is
// covered by the other half of every announcement: the accepted members the
// sharer can still see, read at the time of the stop.
const flockPinHolders = new Map(); // flockId -> Map(sharerId -> Set(memberId))

// Record who this tick's pin went to, and return who held it before and has
// now fallen out of its audience.
function replacePinHolders(flockId, sharerId, audience) {
  let bySharer = flockPinHolders.get(flockId);
  const previous = bySharer ? bySharer.get(sharerId) : undefined;
  const next = new Set(audience);
  if (next.size > 0) {
    if (!bySharer) { bySharer = new Map(); flockPinHolders.set(flockId, bySharer); }
    bySharer.set(sharerId, next);
  } else if (bySharer) {
    bySharer.delete(sharerId);
    if (bySharer.size === 0) flockPinHolders.delete(flockId);
  }
  return previous ? [...previous].filter((id) => !next.has(id)) : [];
}

// Everyone holding this sharer's pin in this flock, forgotten as it is read:
// the caller is about to tell them the share is over.
function takePinHolders(flockId, sharerId) {
  const bySharer = flockPinHolders.get(flockId);
  if (!bySharer) return [];
  const held = bySharer.get(sharerId);
  bySharer.delete(sharerId);
  if (bySharer.size === 0) flockPinHolders.delete(flockId);
  return held ? [...held] : [];
}

// A POSITION ALREADY ON ITS WAY WHEN THE SHARE ENDED. update_location awaits
// the membership check and then the roster and block reads before it emits,
// and a stop (the sharer's own, their leaving the plan, the plan being
// deleted, a dropped connection) can be announced in that gap. The tick then
// resumed, posted the position to maps that had just cleared it and recorded
// its audience as holders again, and the sharer's app, having stopped, sent
// nothing that would end it a second time.
//
// So every way a share ends marks it, synchronously, before its own first
// await: `f:<flock>` for the whole plan, `s:<flock>:<sharer>` for one person.
// A tick reads both marks when it arrives and again after its reads, and a
// mark that moved means a stop was announced in between, so the tick is
// dropped. Marks are values of one counter that only rises, so a mark is
// never reused; an old one is pruned once no tick could still be holding it,
// and a pruned mark reads as 0, which only ever drops a tick, never keeps one.
//
// A DM share has the same race and the same answer, under `d:<sharer>:<peer>`
// (markDmShareEnded, read by dm_share_location).
const shareEndMarks = new Map(); // key -> { seq, at }
let shareEndSeq = 0;
const SHARE_END_MARKS_MAX = 5000;
const SHARE_END_MARK_TTL_MS = 10 * 60 * 1000;

function setShareEndMark(key) {
  const now = Date.now();
  shareEndSeq += 1;
  shareEndMarks.set(key, { seq: shareEndSeq, at: now });
  if (shareEndMarks.size > SHARE_END_MARKS_MAX) {
    for (const [k, v] of shareEndMarks) {
      if (now - v.at > SHARE_END_MARK_TTL_MS) shareEndMarks.delete(k);
    }
  }
}

function markShareEnded(flockId, sharerId) {
  setShareEndMark(sharerId == null ? `f:${flockId}` : `s:${flockId}:${sharerId}`);
}

function shareEndMark(flockId, sharerId) {
  const plan = shareEndMarks.get(`f:${flockId}`);
  const own = shareEndMarks.get(`s:${flockId}:${sharerId}`);
  return `${plan ? plan.seq : 0}/${own ? own.seq : 0}`;
}

// One person's DM share with one peer. Written by dm_stop_sharing_location
// once the pair has passed its block and relationship checks, so a key only
// ever names a pair that could share.
function markDmShareEnded(sharerId, receiverId) {
  setShareEndMark(`d:${sharerId}:${receiverId}`);
}

function dmShareEndMark(sharerId, receiverId) {
  const own = shareEndMarks.get(`d:${sharerId}:${receiverId}`);
  return own ? own.seq : 0;
}

// Test seam: rate limiting and the share count are process-global state, so
// tests need a way back to a known-empty starting point.
function __resetRateLimiters() {
  socketBuckets.clear();
  userBuckets.clear();
  userSockets.clear();
  relayedNotifications.clear();
  dmShareCounts.clear();
  flockPinHolders.clear();
  shareEndMarks.clear();
}

// --- Live session revalidation -------------------------------------------
//
// authenticateSocket (middleware/auth.js) runs ONCE, at the handshake. After
// that the connection is trusted for as long as it stays open, and a socket
// stays open indefinitely (pingInterval keeps it alive; there is no maximum
// lifetime). That made every server-side revocation a no-op against an already
// connected client:
//   - a password change bumps users.token_version, which is precisely how a
//     victim is meant to evict someone holding a stolen JWT — the thief's live
//     socket kept receiving every message, DM, budget ceiling and live location
//     and kept posting as the victim;
//   - the OAuth account-claim in routes/auth.js bumps it for the same reason,
//     with the same hole;
//   - DELETE /api/users/me removes the row but leaves the socket in `user:{id}`
//     and every `flock:{id}` room it had joined;
//   - the 24h token expiry never arrived for a connection that predated it.
// (A moderator ban is the one case already handled — routes/admin.js calls
// disconnectSockets — and it stays handled here too, for ban paths that don't.)
const SESSION_RECHECK_MS = 60_000;

// tokenVersionOf ("a missing or non-integer version reads as 0") is imported
// from middleware/auth.js — it used to be a local copy of that file's private
// rule, which meant a change to how a missing `tv` claim is read there would
// not have reached the live-socket revalidation here.

// Pure: given the token's claims and the CURRENT user row, why (if at all) must
// this connection die? Mirrors authenticateSocket in middleware/auth.js — the
// handshake's rule set, which is the right one to mirror, and NOT the REST
// `authenticate`, which additionally applies the UNVERIFIED_DENY table to a
// request path. That gate has no socket equivalent and does not need one: every
// action it denies (creating a flock, joining, inviting, friend requests,
// payment handles) is persisted over REST, and the socket handlers for those
// only relay a row the REST endpoint already wrote. Refuse the write and the
// relay has nothing to announce.
function evaluateSession(decoded, row) {
  if (!row) return 'account_deleted';
  if (row.is_banned) return 'account_suspended';
  if (tokenVersionOf(decoded?.tv) !== tokenVersionOf(row.token_version)) return 'session_revoked';
  return null;
}

// One revalidation pass over a live connection. Returns the reason the socket
// was cut (or null), which is what the tests assert on.
async function revalidateSession(socket) {
  try {
    let decoded;
    try {
      decoded = jwt.verify(socket.handshake?.auth?.token, process.env.JWT_SECRET, { algorithms: TOKEN_ALGORITHMS });
    } catch (_) {
      // Expired or tampered — the same verdict the handshake would give it.
      // An expired one is rare now: the client renews its session before the
      // access token runs out and re-dials with the new token
      // (frontend/src/services/socket.js), and on this reason App.js tries a
      // renewal before it signs anybody out.
      revokeSession(socket, 'session_expired');
      return 'session_expired';
    }

    // Round 18: the token is re-verified above, and then the ROW is looked up
    // by socket.user.id — two identities that authenticateSocket set from the
    // same claim and that nothing here checked still agree. If they ever drift
    // (a future handshake path that sets socket.user from something other than
    // decoded.userId), this function would be checking one account's token
    // version against another account's row and calling the session healthy.
    // Same reasoning as the TOKEN_ALGORITHMS pin at the top of the file: cost
    // nothing, and it cannot become wrong later without being noticed.
    if (Number(decoded?.userId) !== Number(socket.user?.id)) {
      revokeSession(socket, 'session_revoked');
      return 'session_revoked';
    }

    // Round 23: reconcile the presence cache with the ROOM state before
    // anything that can throw. routes/flocks.js revokes room access directly
    // when a membership ends (socketsLeave on leave and on delete), which
    // roomUsers cannot observe — so the departed member's presence entry
    // outlived the revocation for the life of their connection: later joiners
    // were handed a roster naming them as online, and their eventual
    // disconnect announced `member_offline` by name into a flock they had
    // left. An entry whose socket is no longer in the room it claims is stale.
    // (join_flock runs the same check against the adapter's room set at read
    // time; this timer covers the paths where nobody joins again.)
    for (const [key, users] of roomUsers) {
      if (users.has(socket.id) && !socket.rooms.has(`flock:${key}`)) {
        forgetPresence(key, socket.id);
      }
    }

    const result = await pool.query(
      'SELECT id, email, name, role, profile_image_url, is_banned, token_version FROM users WHERE id = $1',
      [socket.user.id]
    );
    const row = result.rows[0];
    const reason = evaluateSession(decoded, row);
    if (reason) {
      revokeSession(socket, reason);
      return reason;
    }

    // Refresh the snapshot every handler broadcasts from, so a renamed or
    // demoted account stops speaking under its old name and role. Mutated IN
    // PLACE on purpose: registerHandlers closes over `socket.user` once, so
    // replacing the object would leave every handler holding the stale one.
    if (socket.user) Object.assign(socket.user, row);

    // Flock room membership is checked at join_flock and then trusted for the
    // life of the connection, while `flock:{id}` carries the budget ceiling
    // (routes/budget.js) and per-person bill shares (routes/billing.js).
    // Re-check it, so a membership that ended cannot leave a listener behind.
    const joined = [...socket.rooms].filter((r) => typeof r === 'string' && r.startsWith('flock:'));
    if (joined.length > 0) {
      const numericIds = joined
        .map((r) => r.slice('flock:'.length))
        .filter((id) => /^\d+$/.test(id))
        .map(Number);
      const allowed = numericIds.length
        ? await pool.query(
            "SELECT flock_id FROM flock_members WHERE user_id = $1 AND status = 'accepted' AND flock_id = ANY($2::int[])",
            [socket.user.id, numericIds]
          )
        : { rows: [] };
      for (const room of staleFlockRooms(joined, allowed.rows.map((r) => r.flock_id))) {
        socket.leave(room);
        forgetPresence(room.slice('flock:'.length), socket.id);
      }
    }
    return null;
  } catch (_) {
    // A database blip must never disconnect anyone — try again next tick.
    return null;
  }
}

// Pure: which `flock:*` rooms is this socket in that its membership no longer
// justifies? Anything that is not a plain integer id backed by an accepted
// membership is stale — unparseable room names fail closed.
function staleFlockRooms(rooms, allowedFlockIds) {
  const allowed = new Set([...(allowedFlockIds || [])].map((id) => String(id)));
  return [...(rooms || [])]
    .filter((r) => typeof r === 'string' && r.startsWith('flock:'))
    .filter((r) => !allowed.has(r.slice('flock:'.length)));
}

// --- Venue subscription gate ----------------------------------------------
//
// Same rule routes/checkin.js applies to an NFC tap, applied to a live
// subscription: the id must be shaped like a Google place id, and it must name
// a venue we already know. Round 16: the rule used to be copied here and in
// routes/checkin.js, and the comment that stood in this spot asked for a shared
// module. utils/places.js is that module, and both call sites now import it, so
// the security rule has one definition instead of two that can drift.
//
// Round 18: what stood here was an OPEN DECISION — isKnownVenue also counted
// `EXISTS (SELECT 1 FROM flocks WHERE venue_id = $1)`, which was self-serve
// (creating a flock is free and its venue_id is a client-supplied string), and
// this comment recorded the verdict to drop that clause on behalf of both
// consumers. utils/places.js round 17 carried it out. "Known" now means a
// claimed venue_profiles row, a provisioned sensor_devices row, or a curated
// ml_venues row — three kinds of evidence WE create, none of them mintable by
// an account. A stale open-question is worse than none: the next reader would
// have gone looking for a hole that is already closed, or assumed the clause
// was still there and reasoned from it.
//
// What to know about the current rule, since it does cost something: a deployed
// NFC tag whose venue has no profile, sensor or ml_venues row answers 404 until
// that row is written, and isKnownVenue fails CLOSED on a database error rather
// than throwing. See the long note in utils/places.js.
const MAX_VENUE_ROOMS_PER_SOCKET = 10;

// --- Wire-value normalizers ------------------------------------------------
//
// Socket payloads get none of express-validator's coercion, so every handler
// used to interpret ids and short strings its own way. asId is the socket
// equivalent of `param('id').isInt()`, and normalizeEmoji is the one emoji rule
// the REST routes call too, so the socket and REST twins of the same feature
// agree on what they accept.
//
// STRICT on purpose: parseInt('5abc') is 5 and Number.isInteger says yes, and
// Postgres silently trims ' 5 ' when casting to int — both produced ids that
// resolved in SQL but did not match the `user:5` room name built by string
// interpolation, so writes landed and deliveries did not.
// Bounded to the SERIAL (int4) range these columns actually use. Round 16
// second pass: without the ceiling, '99999999999999999999' passed the digit
// test, became 1e20, and reached Postgres as an out-of-range int — a swallowed
// error instead of a rejection, one query later than it needed to be.
const MAX_SERIAL_ID = 2147483647;
function asId(value) {
  const n = Number.isInteger(value)
    ? value
    : (typeof value === 'string' && /^\d+$/.test(value.trim()) ? parseInt(value.trim(), 10) : NaN);
  if (!Number.isInteger(n) || n < 1 || n > MAX_SERIAL_ID) return null;
  return n;
}

// Round 16: `typeof lat !== 'number'` was the only check on a coordinate, and
// `typeof NaN === 'number'` is true — so NaN and Infinity passed straight
// through to every peer's map, where JSON.stringify turns them into `null`.
// Coordinates that are not real coordinates are refused.
function isLatLng(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng)
    && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

// ONE EMOJI, NOT A SHORT STRING (2026-11-17). This used to take any string of
// 1-10 characters, so a reaction could be a word, a blocked one included, and
// it became a pill under the message for every member: the chat screen reads
// message_text and nothing reads a reaction. A reaction is now one emoji: a
// pictograph with its optional variation selector or skin tone, joined to more
// by zero-width joiners (families, the rainbow flag), a pair of regional
// indicators (a country flag), a keycap, or a tag-sequence flag. Every one the
// app offers passes (ChatDetail.js and App.js offer ❤️ 👍 😂 🔥).
//
// Bounded in CODE POINTS, which is what Postgres counts for the VARCHAR(10)
// column (emoji_reactions and dm_emoji_reactions alike). A UTF-16 length let
// six ❤️ (12 code points) through to a 22001 that came back a 500.
//
// routes/messages.js applies this to both add routes, so the three ways to add
// a reaction take the same values.
const ONE_EMOJI = /^(?:\p{Regional_Indicator}{2}|[0-9#*]\u{FE0F}?\u{20E3}|\p{Extended_Pictographic}(?:\u{FE0F}|\p{Emoji_Modifier})?(?:[\u{E0020}-\u{E007E}]+\u{E007F})?)(?:\u{200D}\p{Extended_Pictographic}(?:\u{FE0F}|\p{Emoji_Modifier})?)*$/u;
const MAX_EMOJI_CODE_POINTS = 10;
function normalizeEmoji(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  // Two UTF-16 units per code point at most, so this refuses nothing the
  // column could hold and keeps a long string away from the pattern.
  if (trimmed.length > MAX_EMOJI_CODE_POINTS * 2) return null;
  if (!ONE_EMOJI.test(trimmed)) return null;
  if ([...trimmed].length > MAX_EMOJI_CODE_POINTS) return null;
  return trimmed;
}

// THE SENDER'S OWN NAME FOR ONE SEND, handed back on the sender's copies so
// their app can tell which of its in-flight bubbles a stored row belongs to.
// Without it the app matched an echo on text, type and whether there was a
// photo, so two sends that look alike (two photos with no caption, "ok" twice)
// could be reconciled the wrong way round when the server finished the later
// one first, and the bubble showing one photo then carried the other photo's
// id, so an unsend or a report on it acted on the wrong row.
//
// Validated, kept on the row it names (migration 141, see earlierSend below)
// and never sent to anybody but the account that sent it. A value that is not
// a short token of letters, digits, dashes and underscores is dropped rather
// than refused, so a malformed one costs the sender their exact match and
// never the message itself. routes/messages.js reads the REST twin's copy
// through this.
const CLIENT_ID_SHAPE = /^[A-Za-z0-9_-]{1,64}$/;
function readClientId(value) {
  return typeof value === 'string' && CLIENT_ID_SHAPE.test(value) ? value : null;
}

// The sender's copy of a row: the receipt's first rung, and the client id when
// the send carried one. Only ever emitted to the sender's own account.
function ownEcho(row, clientId, extra = {}) {
  return { ...row, ...extra, ...(clientId ? { client_id: clientId } : {}) };
}

// A SEND THIS ACCOUNT HAS ALREADY STORED (migration 141).
//
// The app waits a few seconds for its own message to come back and, hearing
// nothing, shows "Didn't send. Tap to retry". Hearing nothing is not the same
// as not stored: on a connection that drops between the insert and the echo
// the row is there and everybody else has read it. The retry used to be a new
// message, so the chat got the same line twice, and a photo was screened and
// paid for twice.
//
// The retry now carries the client id of the send it retries, and the four
// send paths ask here before they screen or store anything. The answer is one
// of three things:
//   { row }    the id names a row of THIS conversation that is still up. The
//              caller answers the sender with that row and does nothing else:
//              no insert, no screening, no delivery, no push.
//   { spent }  the id names a row somewhere else, or one that has been unsent
//              or taken down. The send goes ahead as a new message and stores
//              no id, because the unique index would refuse the same one
//              twice. The sender still gets it back on the echo.
//   null       never seen, or the send carried none.
//
// The row comes back in the history read's shape (the thumbnail in place of
// the photo), because the sender's app treats it as it would a reloaded row.
const EARLIER_SEND_SQL = {
  flock: `SELECT m.id, m.flock_id, m.sender_id, m.message_text, m.message_type,
                 m.venue_data, m.created_at, m.thumb_url, m.reply_to_id,
                 m.is_hidden IS TRUE AS is_hidden, m.sender_deleted_at,
                 CASE WHEN m.thumb_url IS NOT NULL THEN NULL ELSE m.image_url END AS image_url
            FROM messages m
           WHERE m.sender_id = $1 AND m.client_id = $2`,
  dm: `SELECT dm.id, dm.sender_id, dm.receiver_id, dm.message_text, dm.message_type,
              dm.venue_data, dm.reply_to_id, dm.read_status, dm.created_at,
              dm.delivered_at, dm.opened_at, dm.thumb_url,
              COALESCE(dm.is_hidden, false) AS is_hidden, dm.sender_deleted_at,
              CASE WHEN dm.thumb_url IS NOT NULL THEN NULL ELSE dm.image_url END AS image_url
         FROM direct_messages dm
        WHERE dm.sender_id = $1 AND dm.client_id = $2`,
};

async function earlierSend(kind, senderId, clientId, conversationId) {
  if (!clientId) return null;
  const found = await pool.query(EARLIER_SEND_SQL[kind], [senderId, clientId]);
  const row = found.rows[0];
  if (!row) return null;
  const here = kind === 'flock'
    ? Number(row.flock_id) === Number(conversationId)
    : Number(row.receiver_id) === Number(conversationId);
  if (!here || row.is_hidden || row.sender_deleted_at) return { spent: true };
  return { row };
}

// The sender's copy of a row they had already stored: the stored row, their
// own name on it, and the receipt's first rung. Sent to the device that asked
// and to nobody else. Every other device of theirs got the row when it was
// first stored, or reads it from history.
function earlierCopy(row, senderName, clientId) {
  return ownEcho({ ...row, sender_name: senderName, reactions: [] }, clientId, { status: 'sent' });
}

// A PHOTO GOES OUT LIVE AS ITS THUMBNAIL, by the rule the history reads have
// kept since migration 053: `CASE WHEN thumb_url IS NOT NULL THEN NULL ELSE
// image_url END` (routes/messages.js, flock and DM history alike). The four
// send paths, send_message and send_dm here and their REST twins, fanned out
// the INSERT ... RETURNING * row as it stood, so every member's socket carried
// the whole photo (up to about 700 KB of base64) on each send and the sender
// got it back again in the echo, while a history read of the same thread
// carried only thumbnails. Every live event queued behind that frame on the
// same socket (typing, votes, the next message) waited for it.
//
// Nothing on the client needs the full photo on the live row. The sender's
// bubble keeps the image it drew; everyone else draws the thumbnail, which is
// what they would draw after any reload; and the viewer fetches the original
// on tap from GET /flocks/:id/messages/:messageId/image or the DM twin, which
// is where it has come from for history rows all along. A row with no
// thumbnail keeps its image, as history does, because the client's thumbnail
// step can come back empty and the photo would otherwise arrive as nothing.
//
// Applied to the stored row in place, right after the INSERT, so every copy
// built from it afterwards (the echo, each member's copy, the HTTP answer) is
// already the live shape and no path can forget one of them.
//
// THE SENDER'S CLIENT ID COMES OFF HERE TOO. Since migration 141 the stored
// row carries it, RETURNING * hands it back, and every copy below is built
// from this object, each member's included. It belongs to the sender alone:
// ownEcho puts it back on their copies and on nothing else.
function toLiveImageShape(row) {
  if (row && row.thumb_url) row.image_url = null;
  if (row) delete row.client_id;
  return row;
}

// Reusable membership check for socket handlers
async function verifyMembership(flockId, userId) {
  const result = await pool.query(
    "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
    [flockId, userId]
  );
  return result.rows.length > 0;
}

// Round 13: dm_vote_venue and dm_pin_venue accepted ANY receiverId the caller
// had not been blocked by, so a stranger could write rows into a conversation
// they are not part of. dm_pinned_venues is keyed on the (user1, user2) PAIR
// and upserts, so a single event from an outsider OVERWRITES whatever those two
// people had pinned. Persisting DM handlers require a real relationship: an
// accepted friendship, or a DM that already exists between the two accounts.
// (Round 24: the ephemeral handlers — typing, location — no longer stop at the
// block check either. See the long note above dm_share_location.)
//
// Round 16: the definition moved to utils/relationships.js so the REST twins in
// routes/messages.js can hold the same rule.
//
// Round 18: `send_dm` uses it too now. It used to be the documented exception,
// on the grounds that the REST route admitted any existing user; that route now
// requires a relationship, so the exception had quietly become the one way left
// to drop a message into a stranger's inbox. See the note in that handler.

// Room broadcast with the actor's blocked users excluded, for the presence
// events that are cheap and frequent enough that a per-member fan-out would be
// the wrong trade. `except()` takes room names, and every socket is in its own
// `user:{id}` room (joined on connect), so excluding those rooms excludes those
// people wherever they are connected from.
//
// `emitter` is either `socket.to(room)` (everyone but me) or `io.to(room)`
// (everyone). Falls back to an unfiltered emit only on a broadcaster that has
// no `except` — i.e. a stub — never on a block lookup failure, which fails
// CLOSED by throwing out to the caller's guard.
function broadcastExcluding(emitter, invisibleIds, event, payload) {
  let target = emitter;
  const ids = [...(invisibleIds || [])];
  if (ids.length && typeof target.except === 'function') {
    target = target.except(ids.map((id) => `user:${id}`));
  }
  target.emit(event, payload);
}

// The presence variant: looks the block list up, and stays silent rather than
// broadcasting unfiltered if it cannot.
async function announceToRoomExcludingBlocked(socket, room, event, payload) {
  let invisible = [];
  try {
    invisible = await getInvisibleUserIds(payload.userId);
  } catch (_) {
    // Fail closed. A presence ping is worth far less than the guarantee that a
    // blocked user never sees it.
    return;
  }
  broadcastExcluding(socket.to(room), invisible, event, payload);
}

// WHO A BLOCK-AWARE FAN-OUT ABOUT `actorId` REACHES, read into memory: the
// plan's accepted members other than the actor (and its invitees, with
// opts.includeInvited) and the actor's block and ban set, in the reads and the
// order emitToFlockExcludingBlocked has always made them.
//
// opts.db is the client of a caller inside a transaction that holds the plan's
// row FOR UPDATE (the leave and the two plan deletes in routes/flocks.js).
// Its reads then run on that connection: checking a second one out of the
// 20-slot pool while the first is held is the shape utils/blocks.js warns
// turns a slow moment into pool exhaustion. Those callers read the audience
// here BEFORE the write that removes the roster, and announce from it only
// AFTER their COMMIT, so nobody is told about a leave or a delete that did not
// happen. A read that fails on such a connection has aborted its transaction
// in Postgres, whatever the JavaScript catches, so the caller decides what
// that means for its write; this never swallows it.
async function readFlockAudience(flockId, actorId, opts = {}) {
  const db = opts.db || pool;
  const members = await db.query(
    "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted' AND user_id != $2",
    [flockId, actorId]
  );
  let invited = [];
  if (opts.includeInvited) {
    // A person holding an invite card hears a time or venue change, and a
    // deletion, the same as a member; until now every fan-out went to accepted
    // rows only, so the card kept the old time and Accept on a deleted plan
    // answered "Flock not found" with the card still there (lifecycle audit,
    // 2026-09-05).
    const rows = await db.query(
      "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'invited' AND user_id != $2",
      [flockId, actorId]
    );
    invited = rows.rows.map((m) => m.user_id);
  }
  const invisible = await getInvisibleUserIds(actorId, db);
  return { members: members.rows.map((m) => m.user_id), invited, invisible };
}

// Block-aware alternative to a flock-room broadcast: emits to each accepted
// member individually, skipping anyone blocked either way with the actor.
// Room broadcasts leaked typing/vote identity across blocks (round 4).
//
// opts.audience is one readFlockAudience already made, for a caller that read
// it before its write and announces after its COMMIT; everyone else has it
// read here, on opts.db or the pool (see readFlockAudience).
async function emitToFlockExcludingBlocked(io, flockId, actorId, event, payload, opts = {}) {
  const audience = opts.audience || await readFlockAudience(flockId, actorId, opts);
  const invisible = new Set(audience.invisible);
  for (const id of [...audience.members, ...(audience.invited || [])]) {
    if (invisible.has(id)) continue;
    io.to(`user:${id}`).emit(event, payload);
  }
}

// A REPLY'S QUOTE HAS ITS OWN AUDIENCE, answered once here for both flock send
// paths: send_message below and its REST twin, POST /api/flocks/:id/messages in
// routes/messages.js, which imports this rather than spelling the rule twice.
//
// A quote is a second path to the quoted person's words. Each send path fans
// out ONE payload object, filtered by the SENDER's invisible set, which decides
// who receives the reply at all and says nothing about the person being quoted:
// if Alice replies to Bob and Carol has blocked Bob, Carol is not in Alice's
// set and would receive Bob's sentence quoted inside Alice's reply. The history
// read in routes/messages.js drops that quote per viewer, since it builds a
// response per request; a fan-out cannot, so it cuts a second copy instead.
// Without this, blocking holds on reload and fails live. The REST twin went
// without it for a while and did exactly that.
//
// Returns copyFor(memberId): the message as built for members who can see the
// quoted sender, and the same row minus `reply_to` for members who cannot.
// They still get the reply, which the sender is entitled to send them, and
// reply_to_id stays on it, which every client already draws as an ordinary
// message. At most one question per send, and only when a quote names
// somebody: a plain message, and a quote whose author was deleted
// (messages.sender_id is ON DELETE SET NULL), ask nothing.
//
// `quoted` is the row the caller read for the quote: its sender_id, and
// sender_banned (`u.is_banned IS TRUE AS sender_banned`, read in the same
// statement). A BANNED author's words are withheld from every copy. The
// history read drops that quote for every viewer, because every viewer's
// invisible set carries every banned account, but the question below is the
// quoted author's OWN set, which names only the people they have a block
// with, so on its own it handed a banned member's sentence to the whole room
// live while the reload showed nobody. Anything but an explicit false reads
// as banned, so a caller that forgets to select the column withholds its
// quotes instead of leaking one.
async function replyCopies(message, quoted) {
  const quotedSenderId = quoted ? quoted.sender_id : null;
  if (!message.reply_to || !quotedSenderId) return () => message;
  const withoutQuote = quoteWithheld(message);
  if (quoted.sender_banned !== false) return () => withoutQuote;
  const hiddenFrom = new Set(await getInvisibleUserIds(quotedSenderId));
  if (hiddenFrom.size === 0) return () => message;
  return (memberId) => (hiddenFrom.has(memberId) ? withoutQuote : message);
}

// The row with its quote cut out, or the row itself when it quotes nothing.
// What a copy becomes when nobody could say who may see the quote: the send
// paths answer the SENDER with this too when the question behind copyFor
// failed, since a crafted reply_to_id is a way to ask for words the sender
// may not be allowed to read (a banned author's, or somebody's across a
// block), and the history read would not have shown them either.
function quoteWithheld(message) {
  if (!message || !message.reply_to) return message;
  const { reply_to: _withheld, ...rest } = message;
  return rest;
}

// THE END OF A FLOCK SHARE, told to everyone who may be holding its pin.
//
// Two halves. The recorded holders (see flockPinHolders) are everyone this
// process handed the pin to, blocked since or not, left since or not, and
// they cost no query, so a database that cannot answer never costs them the
// stop. Then every accepted member the sharer can still see, which is who a
// pin handed out before this process started would have reached. That half
// asks the block list and skips anyone in it who is not a recorded holder: a
// person blocked before the share began never saw the pin, and the stop would
// tell them nothing except when the sharer went quiet.
//
// opts.invisible is the sharer's block and ban set when the caller already
// holds it (the disconnect asks once for every flock). null means the lookup
// failed, and then only the holders are told: the roster half cannot be
// filtered, and the holders are the people with a pin to clear. opts.roster
// false skips the roster half for a caller who is no longer a member.
// opts.audience is a readFlockAudience the caller already made (the leave
// route reads it on its own transaction before the membership row goes, and
// announces after the COMMIT), and the roster half is then taken from it with
// no read at all.
//
// Addressed to each `user:{id}`, never to `flock:{id}`: that room holds only
// the sockets on that chat screen, so a member on the Map tab received every
// position and, when the stop went to the room, never the stop, and kept the
// pin for the rest of the session. Carries { userId, flockId } and no
// position, the shape App.js has always read. Never throws; returns the ids
// it told, for tests and logs.
async function announceFlockShareEnded(io, sharerId, rawFlockId, opts = {}) {
  const flockId = asId(rawFlockId);
  if (!io || flockId === null || sharerId === null || sharerId === undefined) return [];
  // Before the first await, so a tick already reading its roster is dropped
  // rather than posting the position after this stop (markShareEnded).
  markShareEnded(flockId, sharerId);
  const told = new Set(takePinHolders(flockId, sharerId));
  if (opts.audience) {
    const invisible = new Set(opts.audience.invisible);
    for (const id of opts.audience.members) {
      if (!invisible.has(id)) told.add(id);
    }
  } else if (opts.roster !== false && opts.invisible !== null) {
    try {
      // Same two independent reads update_location makes, in one concurrent
      // round trip (latency audit, 2026-09-12): until this lands a map is
      // claiming somebody is somewhere they left. Uncached for the reasons
      // written out above update_location's pair of reads.
      const [members, invisibleIds] = await Promise.all([
        pool.query(
          "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted' AND user_id != $2",
          [flockId, sharerId]
        ),
        Array.isArray(opts.invisible) ? opts.invisible : getInvisibleUserIds(sharerId),
      ]);
      const invisible = new Set(invisibleIds);
      for (const m of members.rows) {
        if (!invisible.has(m.user_id)) told.add(m.user_id);
      }
    } catch (err) {
      console.error('location stop roster error:', err.message);
    }
  }
  try {
    for (const id of told) {
      io.to(`user:${id}`).emit('member_stopped_sharing', { userId: sharerId, flockId });
    }
  } catch (err) {
    console.error('location stop emit error:', err.message);
  }
  return [...told];
}

// A deleted plan takes every pin shown in it off every map. The delete paths
// in routes/flocks.js call this once the delete has committed, when the
// roster is already gone, so it is the recorded holders alone: everyone this
// process handed a position in that plan to. Synchronous and query-free, and
// it never throws, because its callers have already committed the delete.
//
// WHAT A RESTART COSTS, and why that is not answered with a roster read. The
// record is process memory, so a plan deleted just after a deploy finds no
// holders and sends nothing from here. It is rebuilt by every live share's
// next position (every ten seconds), so the gap is the first tick after a
// start. And the stop is not the only thing that clears these pins: the delete
// sends flock_deleted to the plan's roster before the rows go (everyone but a
// member with a block against whoever deleted it), the app drops every pin of
// a deleted plan on it (frontend/src/lib/livePins.js), and it drops any pin
// that has gone a minute without a position, which covers that one member. A
// stop per possible sharer to every member, read before the delete, would be
// a member-squared burst on every delete to cover those ten seconds.
function announceFlockSharesEnded(io, rawFlockId) {
  const flockId = asId(rawFlockId);
  if (!io || flockId === null) return;
  // Every share in the plan, recorded or not: a first tick still reading its
  // roster has no holders yet and must not post after the delete.
  markShareEnded(flockId, null);
  const bySharer = flockPinHolders.get(flockId);
  if (!bySharer) return;
  flockPinHolders.delete(flockId);
  try {
    for (const [sharerId, holders] of bySharer) {
      for (const id of holders) {
        io.to(`user:${id}`).emit('member_stopped_sharing', { userId: sharerId, flockId });
      }
    }
  } catch (err) {
    console.error('location stop on delete error:', err.message);
  }
}

// --- Per-member fan-out ----------------------------------------------------
//
// `flock:{id}` is NOT a membership list. A socket joins it when the client
// opens that flock's screen (join_flock) and stays in it for the life of the
// connection, so a room emit is wrong in both directions at once:
//
//   - it UNDER-delivers, because a member sitting anywhere else in the app —
//     the normal case for anything that happens while they are not staring at
//     the flock — is not in the room at all;
//   - it OVER-delivers, because membership is verified once at join time.
//     revalidateSession sweeps stale rooms, but only on a 60s timer, only when
//     JWT_SECRET is set, and it swallows database errors by design, so the
//     sweep is best-effort and the exposure window is open-ended.
//
// `user:{id}` is joined on connect and is a superset of the flock room, so
// fanning out to each accepted member reaches everyone exactly once and cannot
// reach anyone whose membership has ended. Membership is re-read at emit time,
// which is the property that makes it safe.
//
// `recipients` is for the one case the query cannot serve: an event about a
// flock whose rows are already gone (a delete CASCADEs flock_members away, so
// the members must be captured BEFORE the delete and passed in here).
//
// Returns the ids it delivered to (handy for tests and logging).
async function emitToFlockMembers(io, flockId, event, payload, recipients) {
  if (!io) return [];
  let ids = recipients;
  if (!Array.isArray(ids)) {
    const members = await pool.query(
      "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted'",
      [flockId]
    );
    ids = members.rows.map((r) => r.user_id);
  }
  for (const id of ids) {
    io.to(`user:${id}`).emit(event, payload);
  }
  return ids;
}

// --- Read receipts ---------------------------------------------------------
//
// Migration 065. Four writers, and they are here rather than in
// routes/messages.js for one reason: a receipt names a PERSON to other people,
// so every one of them ends in a block-aware fan-out, and the block-aware
// fan-out lives in this file. Both transports call these, so the REST door and
// the socket door cannot answer the same question two different ways — the
// rule the image constants at the top of this file already follow.
//
// utils/messageStatus.js is the other half and has no imports at all: it turns
// stored state into the word StatusLine draws. This half writes the state.
//
// WHAT NEVER RECEIPTS. A moderator-hidden row and an unsent row are excluded
// from every DM predicate below, because they are excluded from every read
// path in routes/messages.js and a receipt on a message nobody can see is a
// receipt about nothing. Blocked and banned people are excluded by the fan-out
// (getInvisibleUserIds covers both) and, for DMs, by the block check the
// callers make before they get here.
//
// DELIVERED VS OPENED. Delivered is "the bytes reached a device" and is
// asserted by a live emit or by the recipient's own client pulling the thread.
// Opened is "a person had this thread on screen" and is asserted ONLY by the
// recipient's client saying so. Nothing here infers the second from the first.
// The safe direction IS inferred: opening sets both, so every reader can test
// one column and utils/messageStatus.js can rank the two words without
// checking for the impossible pair.

/**
 * "Did this emit reach a device?", asked the only way the server can ask it.
 *
 * isUserOnline reads io.sockets.adapter.rooms, and a broadcaster that has no
 * adapter behind it (a partial stub, or a shape a future Socket.io version
 * changes) throws rather than answering. That must not become a claim: this
 * answers FALSE for anything it cannot inspect, so an unreadable broadcaster
 * proves no delivery instead of asserting one. Same direction attentiveTokens
 * takes one function below it in services/pushHelper.js — "a room with no
 * socket registry behind it names no device" — and the safe direction here,
 * because the cost of a false negative is a receipt that arrives a moment
 * later from the recipient's own client and the cost of a false positive is a
 * receipt that was never true.
 */
function deliveredToLiveSocket(io, userId) {
  try {
    return isUserOnline(io, userId);
  } catch (_) {
    return false;
  }
}

// The receipt event the flock side emits. One shape from every writer, so a
// client can merge on userId: `name` rides when the caller has it (the roster
// read has names, a send-time delivery sweep does not) and a client that
// already holds the roster from GET /flocks/:id/messages never needs it.
function flockReadPayload(flockId, userId, name, row) {
  return {
    flockId: Number(flockId),
    userId: Number(userId),
    ...(name ? { name } : {}),
    lastDeliveredMessageId: Number(row.last_delivered_message_id) || 0,
    lastOpenedMessageId: Number(row.last_opened_message_id) || 0,
    // The membership row these marks belong to, as the history read's roster
    // carries it (utils/messageStatus.js flockRoster): a member who left and
    // came back has a new row at zero, and the app must not lift the old
    // row's marks onto it.
    seatId: Number(row.seat_id) || null,
  };
}

/**
 * The reader's own delivery watermark, moved forward only.
 *
 * The movement predicate is load-bearing rather than an optimisation: this is
 * called from the history read, which fires on every reconnect, every
 * background catch-up and every scroll to the top of a thread. Without it a
 * member re-opening a quiet flock would fan a receipt that says nothing new
 * out to every other member, every time.
 *
 * Membership is the UPDATE's own predicate, the same shape as unsend and the
 * read cursor in routes/messages.js, so there is no check-then-act window and
 * a non-member simply moves nothing.
 *
 * Returns true when the watermark actually moved.
 */
async function markFlockDelivered(io, flockId, readerId, readerName, upToId) {
  const id = asId(flockId);
  const upTo = asId(upToId);
  if (id === null || upTo === null || !readerId) return false;
  const result = await pool.query(
    `UPDATE flock_members
        SET last_delivered_message_id = $3
      WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'
        AND last_delivered_message_id < $3
      RETURNING last_delivered_message_id, last_opened_message_id, id AS seat_id`,
    [id, readerId, upTo]
  );
  if (result.rows.length === 0) return false;
  if (io) {
    // The ACTOR is the reader, not the sender: "who must not be told that this
    // person read their message" is a question about the READER's blocks, so
    // the fan-out is keyed on them. A room broadcast would hand the reader's
    // identity to somebody they blocked, which is round 4's finding one event
    // later.
    await emitToFlockExcludingBlocked(io, id, readerId, 'flock_read',
      flockReadPayload(id, readerId, readerName, result.rows[0]));
  }
  return true;
}

/**
 * The reader's own OPEN watermark. Sets the delivery watermark alongside it,
 * which is the "opened implies delivered" invariant the readers depend on:
 * a thread can be opened from a push without its history read ever running.
 *
 * GREATEST rather than a movement predicate, and no movement predicate on the
 * emit either, because this one is a deliberate act with a rate limiter in
 * front of it on both transports — and the caller needs to tell "not a member"
 * (no rows) from "already at this point" (a row, nothing moved) so it can
 * answer 404 or 200 rather than guessing.
 *
 * Returns the updated row, or null when the caller is not an accepted member.
 */
async function markFlockOpened(io, flockId, readerId, readerName, upToId) {
  const id = asId(flockId);
  const upTo = asId(upToId);
  if (id === null || upTo === null || !readerId) return null;
  const result = await pool.query(
    `UPDATE flock_members
        SET last_opened_message_id = GREATEST(last_opened_message_id, $3),
            last_delivered_message_id = GREATEST(last_delivered_message_id, $3)
      WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'
      RETURNING last_delivered_message_id, last_opened_message_id, id AS seat_id`,
    [id, readerId, upTo]
  );
  if (result.rows.length === 0) return null;
  if (io) {
    await emitToFlockExcludingBlocked(io, id, readerId, 'flock_read',
      flockReadPayload(id, readerId, readerName, result.rows[0]));
  }
  return result.rows[0];
}

// The DM receipt predicates. A DM has one recipient, so the receipt is a
// property of the row rather than a watermark — and the row's own visibility
// rules ride with it: a taken-down or unsent message is gone from every read
// path in routes/messages.js, so it must not generate a receipt either.
//
// `upToId` bounds the sweep to what the client claims to have. Null means
// "everything from this person", which is what a catch-up ack means.
const DM_RECEIPT_SCOPE = `
      receiver_id = $1 AND sender_id = $2
  AND COALESCE(is_hidden, false) = false AND sender_deleted_at IS NULL
  AND ($3::int IS NULL OR id <= $3)`;

/**
 * Mark DMs from `senderId` to `receiverId` delivered, and tell the sender.
 *
 * The block check is INSIDE by default and fails closed, because this is
 * called from four places and one of them forgetting is how a blocked pair
 * starts exchanging live receipts. `opts.blockChecked` is for the callers that
 * have just run isBlockedBetween on this exact pair (the thread read does it
 * twice already) and exists so the hottest read does not ask a third time.
 *
 * Returns the ids that moved, which is empty on a repeat: every predicate is
 * `IS NULL`, so a second call writes nothing and emits nothing.
 */
async function markDmDelivered(io, receiverId, senderId, upToId, opts = {}) {
  if (!receiverId || !senderId || Number(receiverId) === Number(senderId)) return [];
  if (!opts.blockChecked && await isBlockedBetween(receiverId, senderId)) return [];
  const upTo = upToId == null ? null : asId(upToId);
  if (upToId != null && upTo === null) return [];
  // `opened_at IS NULL` adds no filtering: markDmOpened is the only writer of
  // opened_at and sets delivered_at with it, so an undelivered row is always
  // unopened. It is here for the planner. idx_dm_receipts_pending (migration
  // 065) is partial on `opened_at IS NULL`, and Postgres cannot infer that
  // predicate from `delivered_at IS NULL`, so without it this sweep, which
  // runs on every send_dm, dm_ack and thread read, walked the whole one-way
  // thread (2,718 buffers against 11 with it, measured on a local Postgres,
  // 2026-10-03).
  const result = await pool.query(
    `UPDATE direct_messages SET delivered_at = NOW()
      WHERE ${DM_RECEIPT_SCOPE} AND delivered_at IS NULL AND opened_at IS NULL
      RETURNING id`,
    [receiverId, senderId, upTo]
  );
  const ids = result.rows.map((r) => r.id);
  if (ids.length && io) {
    // To the SENDER's room and nowhere else. The receipt is the sender's fact
    // about their own message; the reader already knows they received it.
    io.to(`user:${senderId}`).emit('dm_delivered', {
      withUserId: Number(receiverId),
      messageIds: ids,
    });
  }
  return ids;
}

/**
 * Mark DMs from `senderId` to `receiverId` opened, and tell the sender.
 *
 * Sets delivered_at alongside, for the same reason markFlockOpened does: a
 * thread opened straight from a push never ran a delivery sweep, and a row
 * that is opened but not delivered would make every reader check two columns
 * to rule out a state that cannot happen.
 */
async function markDmOpened(io, receiverId, senderId, upToId, opts = {}) {
  if (!receiverId || !senderId || Number(receiverId) === Number(senderId)) return [];
  if (!opts.blockChecked && await isBlockedBetween(receiverId, senderId)) return [];
  const upTo = upToId == null ? null : asId(upToId);
  if (upToId != null && upTo === null) return [];
  const result = await pool.query(
    `UPDATE direct_messages
        SET opened_at = NOW(), delivered_at = COALESCE(delivered_at, NOW())
      WHERE ${DM_RECEIPT_SCOPE} AND opened_at IS NULL
      RETURNING id`,
    [receiverId, senderId, upTo]
  );
  const ids = result.rows.map((r) => r.id);
  if (ids.length && io) {
    io.to(`user:${senderId}`).emit('dm_opened', {
      withUserId: Number(receiverId),
      messageIds: ids,
    });
  }
  return ids;
}

// --- Venue content viewers -------------------------------------------------
//
// `venue_content:{placeId}` holds the sockets that have a venue's PUBLIC UGC on
// screen: the reviews and promotions the venue detail card renders from
// /public-reviews and /public-promotions. Its ONE consumer today is the
// moderation takedown in routes/admin.js, which needs to retract a hidden
// review or promotion from every open card rather than only from its author's.
//
// WHY THIS IS NOT `venue:{placeId}`. That room already exists a few hundred
// lines up and it is tempting to reuse. It holds the wrong people in both
// directions:
//
//   - It MISSES viewers. The client joins it from the map bottom sheet
//     (`activeVenue`), while the reviews and promotions live in state keyed on
//     the detail modal, which also opens from a flock card, a search result and
//     a chat share. Every card opened without a map pin would hear nothing.
//   - It ADDS the wrong ones. Map-sheet viewers hold no review or promotion
//     state, and the venue OWNER joins their own `venue:{placeId}` from the
//     dashboard — the one surface App.js deliberately does not retract reviews
//     from, because its header stats come from the server.
//
// Those two sets also have different lifetimes: the crowd feed is worth holding
// while a pin is selected, and this one is worth holding exactly as long as the
// content it can retract. Merging them would make a future change to who may
// subscribe to crowd levels silently change who hears about a takedown.
//
// Same privacy profile as the crowd room, so the same gate: reviews,
// promotions and events here are already served to any signed-in account by
// /public-reviews, /public-promotions and /public-events, and the PAYLOAD
// carries no words, no author and no reason — a content type and an id, so the
// worst a subscriber learns is that a row they could already read is gone.
const VENUE_CONTENT_ROOM = (placeId) => `venue_content:${placeId}`;

// Returns whether it emitted, so a caller (and a test) can tell "delivered to
// an empty room" from "refused to build a room name".
//
// isPlaceIdShaped on the EMIT side as well as the join side. The value comes
// out of venue_reviews/venue_promotions, where google_place_id is a plain
// VARCHAR with no format constraint and is written from a client-supplied
// string on the claim path, so this is the one place a stored value would
// otherwise become a room name.
function emitToVenueContentViewers(io, placeId, event, payload) {
  if (!io || !isPlaceIdShaped(placeId)) return false;
  io.to(VENUE_CONTENT_ROOM(placeId)).emit(event, payload);
  return true;
}

// Guest RSVPs come in over an UNAUTHENTICATED share link (routes/guest.js), so
// there is no connected socket to broadcast from — the REST route calls this.
// Kept as its own name because routes/guest.js already imports it.
async function broadcastGuestRsvp(io, flockId, payload) {
  return emitToFlockMembers(io, flockId, 'guest_rsvp', payload);
}

// --- A DM's venue vote, as each of the two is sent it -----------------------
//
// THE DEAL ON EACH OPTION (2026-11-03). A flock's vote carries, on each option
// with a place id, the deal that member's venue page leads with
// (routes/venues.js voteDealsFor, the venue page's own rules in
// utils/venueDeals.js). Two people choosing a place in a DM were told nothing
// of it, so their options now carry the same thing through the same read, as
// { title, time_slot, days }. Per person, because the rules are: a drink deal
// reaches only a person we know is 21, so in a thread between a 25-year-old
// and a 19-year-old the 19-year-old is told about the food deal or nothing,
// whichever of the two cast the vote.
//
// One deals statement for every option and one birthday read for both people,
// only when a drink deal is among the deals. An option with no deal for that
// person carries no `deal` key, so a tally with none is the shape it always
// was. A failed read costs the options their deals and never the tally:
// voteDealsFor answers none when its read throws, and every caller has already
// committed its vote, or only reads, by the time this runs.
//
// dm_vote_venue below and its REST twins in routes/messages.js (GET and POST
// /api/dm/:userId/venue-votes, the POST being the un-vote too) all take this
// function, so the two transports cannot tell one person two different things
// about an option. Answers a function from a person's id to the tally as that
// person is sent it.
async function dmVotesFor(rows, viewerIds) {
  const dealsOf = await voteDealsFor(rows, viewerIds);
  return (viewerId) => {
    const deals = dealsOf(viewerId);
    return (rows || []).map((row) => {
      const deal = row.venue_id ? deals.get(row.venue_id) : null;
      return deal ? { ...row, deal } : row;
    });
  };
}

// THE DM VOTE TALLY, one statement for the three doors that send it: GET and
// POST /api/dm/:userId/venue-votes in routes/messages.js, and dm_vote_venue
// below. One row a venue name: its place id, the count, and who voted, twice
// and in the same order. `voters` is the names, for display, and what a
// client from before 2026-11-17 reads. `voter_ids` is the accounts, which the
// DM screen finds "your vote" by: it looked for your display name, and a name
// is not an account, so a counterpart who shares yours had their vote drawn
// as your own. Both aggregates are ORDER BY vv.id, the order the votes were
// cast in, so the i-th name and the i-th id are always the same vote.
const DM_VOTE_TALLY_SQL = `
  SELECT venue_name, MIN(venue_id) FILTER (WHERE venue_id IS NOT NULL) AS venue_id, COUNT(*)::int AS vote_count,
         ARRAY_AGG(u.name ORDER BY vv.id) AS voters, ARRAY_AGG(u.id ORDER BY vv.id) AS voter_ids
    FROM dm_venue_votes vv JOIN users u ON u.id = vv.user_id
   WHERE vv.user1_id = $1 AND vv.user2_id = $2
   GROUP BY venue_name ORDER BY vote_count DESC`;

function registerHandlers(io, socket) {
  const user = socket.user; // Set by authenticateSocket middleware

  // Every handler goes through this wrapper: a malformed payload (null where
  // an object is destructured) or a DB error inside a handler without its own
  // try/catch became an unhandled rejection that killed the whole process on
  // Node 18+ (round 8). Handlers keep their local try/catch; this is the net.
  const rawOn = socket.on.bind(socket);
  socket.on = (event, handler) =>
    rawOn(event, async (...args) => {
      try {
        await handler(...args);
      } catch (err) {
        console.error(`socket ${event} handler error:`, err.message);
      }
    });

  // One meter over every inbound packet, ahead of the per-event ones (see
  // allowPacket). Guarded because the test harness's stub sockets implement
  // only what the handlers use; a stub without `use` simply has no global
  // ceiling, which is what the per-event assertions already expect.
  if (typeof socket.use === 'function') {
    socket.use((_packet, next) => {
      if (!allowPacket(socket)) return; // dropped: not calling next() ends it here
      next();
    });
  }

  // WHY A CONNECTION ENDED (2026-11-22). server.js logs every connect and
  // nothing logged a disconnect, so whether realtime was dropping (a ping
  // timeout, an edge cutoff, an eviction) or clients were leaving on purpose
  // (a reload, the app backgrounded) could only be worked out by lining up
  // edge request lines by address by hand. The disconnect handler below logs
  // socket.io's own reason, how long the connection lived and how long since
  // the client last sent anything, which engine.io's 'packet' event (pongs
  // included) tells us. Guarded because the test harness's stub sockets have
  // no engine connection.
  const connectedAt = Date.now();
  let lastInboundAt = connectedAt;
  if (socket.conn && typeof socket.conn.on === 'function') {
    socket.conn.on('packet', () => { lastInboundAt = Date.now(); });
  }

  // Cap concurrent connections for this account (see MAX_SOCKETS_PER_USER).
  trackUserSocket(io, socket);

  // Re-verify this connection's session on a timer (see SESSION_RECHECK_MS).
  // Skipped when there is no JWT_SECRET — the handshake could not have
  // succeeded with one missing, so this only affects stubbed/test sockets.
  if (process.env.JWT_SECRET && socket.handshake) {
    const sessionTimer = setInterval(() => { revalidateSession(socket); }, SESSION_RECHECK_MS);
    if (typeof sessionTimer.unref === 'function') sessionTimer.unref();
    socket.on('disconnect', () => clearInterval(sessionTimer));
  }

  // --- Flock room management ---

  socket.on('join_flock', async (rawFlockId) => {
    if (!allowEvent(socket, 'join_flock', 20, 10_000)) return;
    try {
      // Round 23: normalized like vote_venue (round 16) instead of used raw.
      // The raw value reached the membership query, the room name, the presence
      // key and the echoed payloads, and Postgres trims whitespace when casting
      // to int — so '7 ' passed membership for flock 7 and then joined the
      // phantom room 'flock:7 ' under the phantom presence key '7 ', while the
      // raw spelling went back out in member_joined/room_members where App.js
      // compares with === against the INTEGER id the REST API serves. An id
      // that names no possible flock is dropped before it can cost a query.
      const flockId = asId(rawFlockId);
      if (flockId === null) return;

      // Verify membership before allowing room join
      const membership = await pool.query(
        "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
        [flockId, user.id]
      );

      if (membership.rows.length === 0) {
        socket.emit('error', { message: 'Not a member of this flock' });
        return;
      }

      const key = String(flockId);
      const room = `flock:${key}`;

      // Bound the number of flock rooms one connection can hold. Real usage
      // joins the room that is on screen; memberships are finite but presence
      // bookkeeping should not be able to grow with them without limit.
      const alreadyIn = [...socket.rooms].some((r) => r === room);
      if (!alreadyIn) {
        const held = [...socket.rooms].filter((r) => typeof r === 'string' && r.startsWith('flock:')).length;
        if (held >= 50) return;
      }
      socket.join(room);

      // Track user presence in the room. Keyed by socket id — the old
      // Set-of-objects never deduplicated, so repeated join_flock emits grew
      // presence, memory, and room_members payloads without bound (round 5).
      if (!roomUsers.has(key)) {
        roomUsers.set(key, new Map());
      }
      roomUsers.get(key).set(socket.id, {
        socketId: socket.id,
        userId: user.id,
        name: user.name,
        flockId,
      });

      // Presence is identity, so it obeys blocks like every other live signal
      // (typing, votes, location already do). Without this, blocking someone
      // still told them the moment you opened the flock, under your name.
      //
      // Round 18: this was the one block filter on the file that failed OPEN.
      // An unavailable block list became an EMPTY block list, and the handler
      // carried on to announce `member_joined` under the joiner's name to the
      // whole room and to hand the joiner a roster containing everyone they had
      // blocked. Every counterpart already fails closed — leave_flock's
      // member_offline, the disconnect broadcast, flock_invite_responded,
      // update_location, the send_message fan-out — so a database blip silently
      // reopened, on the arrival half of presence only, exactly what rounds 4/5
      // closed on the departure half. The room join itself stays unconditional:
      // it carries no identity, and refusing it would strand a member outside
      // their own flock over a transient error. Only the two identity-bearing
      // emits are dropped, which is the same trade the rest of the file makes —
      // a missing presence ping beats a leaked one, and the REST roster fills
      // it in on the next read.
      let invisible;
      try {
        invisible = new Set(await getInvisibleUserIds(user.id));
      } catch (_) {
        return;
      }

      // Notify other members. Round 18: this hand-rolled the same `except`
      // chain broadcastExcluding already owns, which is how it came to differ
      // from its siblings in the first place. One implementation, one shape.
      broadcastExcluding(socket.to(room), invisible, 'member_joined', {
        userId: user.id,
        name: user.name,
        flockId,
      });

      // Send current online members to the joining user — deduped by USER,
      // since one person can hold several sockets (phone + tab, reconnects).
      //
      // Round 23: cross-checked against the ROOM'S live socket set first.
      // routes/flocks.js revokes room access directly when a membership ends
      // (`io.in('user:X').socketsLeave('flock:Y')` on leave, `io.socketsLeave`
      // on delete) — which this cache cannot observe, so a departed member's
      // presence entry survived their revocation for as long as their socket
      // stayed connected, and every later joiner was handed an "online" roster
      // naming someone who had left the flock. The adapter's room set is the
      // authoritative record of who is actually still joined; an entry whose
      // socket the room no longer holds is stale and is purged, not listed.
      // Guarded, because stub broadcasters in tests have no adapter rooms —
      // absence of the room set means "cannot verify", which keeps behaviour,
      // never "everyone is stale". revalidateSession runs the same
      // reconciliation on its 60s timer for the paths that never re-join.
      const present = roomUsers.get(key) || new Map();
      const liveRoom = io?.sockets?.adapter?.rooms?.get?.(room);
      const seen = new Set();
      const onlineMembers = [];
      for (const [sid, u] of present) {
        if (liveRoom && sid !== socket.id && !liveRoom.has(sid)) {
          present.delete(sid);
          continue;
        }
        if (seen.has(u.userId)) continue;
        if (invisible.has(u.userId)) continue;
        seen.add(u.userId);
        onlineMembers.push({ userId: u.userId, name: u.name });
      }
      if (present.size === 0) roomUsers.delete(key);
      socket.emit('room_members', { flockId, members: onlineMembers });
    } catch (err) {
      console.error('join_flock error:', err);
      socket.emit('error', { message: 'Failed to join flock room' });
    }
  });

  socket.on('leave_flock', async (rawFlockId) => {
    // Round 23: normalized like join_flock, and SYMMETRICALLY with it — join
    // only ever enters the canonical room now, so leave must compute the same
    // canonical name or a client that joined with "7" and left with "7 " would
    // stay subscribed until the 60s sweep. Detaching stays free and
    // unconditional (see the round 16 note below); an unparseable id still
    // runs the raw-string detach so it remains a harmless no-op, and is then
    // dropped before the announce path, which no junk id may reach.
    const flockId = asId(rawFlockId);
    const key = flockId !== null ? String(flockId) : String(rawFlockId);
    const room = `flock:${key}`;
    socket.leave(room);

    // Remove from presence tracking. Like disconnect, only announce offline
    // when the user has no OTHER socket left in the room (round 7). This runs
    // BEFORE the membership lookup so a bad flockId (which makes the query
    // throw) can never leak a roomUsers entry.
    let announce = true;
    if (roomUsers.has(key)) {
      const users = roomUsers.get(key);
      users.delete(socket.id);
      announce = ![...users.values()].some((u) => u.userId === user.id);
      if (users.size === 0) roomUsers.delete(key);
    }

    // Round 13: this emitted `member_offline` into any room id the caller
    // named, with no membership check — a stranger could push fake presence
    // events into any flock whose id they guessed. Leaving the room and the
    // presence bookkeeping stay unconditional (a removed member must still be
    // able to detach); only the BROADCAST is gated. join_flock already verifies.
    //
    // Round 16: this was the only handler running a database query per event
    // with no ceiling of any kind, and `leave_flock` is the cheapest event on
    // the wire (a bare id), so a tight loop was unbounded database load.
    //
    // Round 16, second pass: the meter deliberately guards ONLY the query and
    // the broadcast, and is checked here rather than at the top of the handler.
    // Rate-limiting the whole handler would mean a refused `leave_flock` left
    // the socket subscribed to `flock:{id}` — which carries the budget ceiling
    // and per-person bill shares. Failing to detach is a worse outcome than
    // the load it would have prevented, so detaching is always free.
    if (flockId === null) return; // a name no real flock can have — nothing to announce
    if (!allowEvent(socket, 'leave_flock', 30, 10_000)) return;
    let isMember = false;
    try { isMember = await verifyMembership(flockId, user.id); } catch (_) { isMember = false; }

    if (announce && isMember) {
      // Round 16: `member_joined` above hides itself from blocked users
      // (rounds 4/5 — "presence is identity, so it obeys blocks like every
      // other live signal"), but its counterpart did not. The result was a
      // one-sided leak in the direction that matters least to the leaker and
      // most to the person who blocked: they never appeared to come online, and
      // then announced, by name, the moment they left.
      await announceToRoomExcludingBlocked(socket, room, 'member_offline', {
        userId: user.id,
        name: user.name,
        flockId,
      });
    }
  });

  // --- Venue rooms (live sensor + checkin updates) ---
  //
  // A venue room is a PUBLIC feed by design — busyness at a bar is not private
  // information, and the same numbers are served unauthenticated by
  // /api/public and the embeddable badge. That is only defensible while the
  // feed stays anonymous, and it did not: `venue_checkin` carried `user_id` and
  // `crowd_update` carried `updated_by`, so subscribing to a handful of venues
  // gave any account a live "who just walked in where" feed, ignoring blocks,
  // on an app whose users are 15-22 (audit 2026-08-14, with the public-surface
  // pass). Both identifiers are gone; see the emit sites.
  //
  // The subscription itself is now gated too, because "no authorization at all"
  // is the wrong default even for public data:
  //   - the id must LOOK like a Google place id, and
  //   - it must name a venue this system actually knows about, so a socket
  //     cannot mint arbitrary room names (Socket.io keeps a map entry per
  //     room) or silently prepare to receive whatever a future event adds.
  // No presence tracking — these are read-only feeds, not group chats.
  const venueRooms = new Set(); // insertion ordered — oldest is evicted first
  socket.on('join_venue', async (data) => {
    if (!allowEvent(socket, 'join_venue', 30, 10_000)) return;
    const placeId = typeof data === 'string' ? data : data?.placeId;
    if (!isPlaceIdShaped(placeId)) return;
    if (!venueRooms.has(placeId)) {
      if (!(await isKnownVenue(placeId))) return;
      // Evict rather than refuse: a real client watches one venue at a time and
      // leaves on unmount, so hitting this cap means stale rooms, and silently
      // refusing the room the user is actually looking at would be a bug.
      while (venueRooms.size >= MAX_VENUE_ROOMS_PER_SOCKET) {
        const oldest = venueRooms.values().next().value;
        venueRooms.delete(oldest);
        socket.leave(`venue:${oldest}`);
      }
    }
    venueRooms.add(placeId);
    socket.join(`venue:${placeId}`);
  });

  socket.on('leave_venue', (data) => {
    const placeId = typeof data === 'string' ? data : data?.placeId;
    if (!placeId) return;
    venueRooms.delete(placeId);
    socket.leave(`venue:${placeId}`);
  });

  // --- Venue CONTENT rooms (live moderation takedowns on public venue UGC) ---
  //
  // Deliberately a SECOND subscription rather than a flag on join_venue: see
  // the note above emitToVenueContentViewers for why the crowd room is the
  // wrong set of people. A client joins this one when it opens a venue card
  // that is holding reviews or promotions and leaves it when that card closes
  // or changes venue, so the room's membership is the set of screens a takedown
  // can actually retract from.
  //
  // Same gate as join_venue, for the same reason: a socket must not be able to
  // mint arbitrary room names, and "the id names a venue we already know" is
  // the rule utils/places.js exists to define once. Same eviction policy too —
  // a real client holds one card at a time, so hitting the cap means stale
  // rooms and refusing the one the user is looking at would be the bug. The Set
  // is separate from venueRooms so the two subscriptions cannot evict each
  // other; a card open on the same venue as the map sheet needs both.
  const venueContentRooms = new Set(); // insertion ordered — oldest evicted first
  socket.on('join_venue_content', async (data) => {
    if (!allowEvent(socket, 'join_venue_content', 30, 10_000)) return;
    const placeId = typeof data === 'string' ? data : data?.placeId;
    if (!isPlaceIdShaped(placeId)) return;
    if (!venueContentRooms.has(placeId)) {
      if (!(await isKnownVenue(placeId))) return;
      while (venueContentRooms.size >= MAX_VENUE_ROOMS_PER_SOCKET) {
        const oldest = venueContentRooms.values().next().value;
        venueContentRooms.delete(oldest);
        socket.leave(VENUE_CONTENT_ROOM(oldest));
      }
    }
    venueContentRooms.add(placeId);
    socket.join(VENUE_CONTENT_ROOM(placeId));
  });

  // No shape check on the way OUT, matching leave_venue: leaving a room you
  // could never have joined is a no-op, and refusing a malformed id here would
  // only strand a socket in a room it wanted to drop. The bare-string form is
  // accepted for the same reason join does, and that half IS tested.
  //
  // `if (!placeId) return` is PARITY WITH leave_venue, not a tested guard, and
  // saying so is cheaper than letting the next reader assume it protects
  // something. Deleting it changes no observable behaviour: Set.delete and
  // socket.leave are both no-ops for a member that is not there, and
  // `venue_content:undefined` is a room name Socket.io never creates because
  // nothing ever joins it. MEASURED, by removing the line and watching every
  // test in __tests__/takedownAudience.test.js still pass.
  socket.on('leave_venue_content', (data) => {
    const placeId = typeof data === 'string' ? data : data?.placeId;
    if (!placeId) return;
    venueContentRooms.delete(placeId);
    socket.leave(VENUE_CONTENT_ROOM(placeId));
  });

  // --- Real-time messaging ---

  socket.on('send_message', async (data) => {
    try {
      if (!allowEvent(socket, 'send_message', 20, 10_000)) {
        socket.emit('error', { message: 'Slow down a moment.' });
        return;
      }
      // `data` is whatever came off the wire, including nothing at all. It used
      // to be destructured bare, so `socket.emit('send_message')` threw a
      // TypeError into the catch below and came back as the generic "Failed to
      // send message" — a server-fault sentence for a client-shaped mistake.
      // send_dm has always read its payload defensively (`data?.receiverId`).
      const { message_type, venue_data, image_url, reply_to_id } = data || {};
      const message_text = stripHtml(typeof data?.message_text === 'string' ? data.message_text.trim() : '');
      // Echo matching only; see readClientId.
      const clientId = readClientId(data?.client_id);

      // Validate inputs. Round 23: asId, like vote_venue — the raw value used
      // to reach the membership query, the insert, and the push payload, so a
      // non-canonical spelling ('7 ') wrote real rows while anything worse was
      // a thrown query dressed up as the generic "Failed to send message".
      const flockId = asId(data?.flockId);
      if (flockId === null) {
        socket.emit('error', { message: 'That flock could not be found.' });
        return;
      }
      // A message must CARRY something: text or an image.
      //
      // The old rule was `!message_text && message_type !== 'image'`, which is
      // a test of the TYPE LABEL rather than of the payload, and it was wrong in
      // both directions. A bare `{ message_type: 'image' }` with no image and no
      // text passed it and stored an empty row (a blank bubble in the thread),
      // while a photo whose caller had not set message_type was refused even
      // though it carried an image. routes/messages.js already spells the rule
      // as "text or an image" and its comment asks this handler to adopt that
      // one rather than the other way round; this is that. Nothing a real client
      // sends changes: every image send carries image_url.
      const imageCheck = checkInboundImage(image_url);
      if (!message_text && !imageCheck) {
        socket.emit('error', { message: EMPTY_MESSAGE });
        return;
      }
      if (message_text.length > 5000) {
        socket.emit('error', { message: MESSAGE_TOO_LONG_MESSAGE });
        return;
      }
      // UGC text filter (Apple 1.2) — reject objectionable content before storing.
      if (!moderateChatText(message_text).allowed) {
        socket.emit('error', { message: TEXT_REJECTED_MESSAGE });
        return;
      }
      const allowedTypes = ['text', 'venue_card', 'image'];
      const safeType = allowedTypes.includes(message_type) ? message_type : 'text';

      // Image safety (round 3): socket sends bypassed the moderation endpoint
      // entirely. Only data-URL images are accepted (no arbitrary remote URLs
      // that could track recipients), and every image is screened fail-closed
      // before it is stored or delivered.
      //
      // The FREE image refusals (format, size) stay ahead of the membership
      // query below, matching the REST twin where the validator chain runs
      // before any query. Only the BILLED half moves behind membership.
      if (imageCheck && !imageCheck.ok) {
        socket.emit('error', { message: imageCheck.message });
        return;
      }

      // Verify membership — BEFORE the billed Vision call below, not after it.
      // Round 23: this query used to sit after image moderation, so a
      // non-member (including a member kicked mid-session whose socket was
      // still open) could make this handler spend a PAID Cloud Vision call per
      // attempt on a flock they could never deliver into — 10/min per socket,
      // 20/min per account, of someone else's money. The REST twin has always
      // run membership ahead of moderateImage (routes/messages.js: "a stranger
      // who cannot deliver the message must not be able to spend money finding
      // that out" is send_dm's phrasing of the same rule), so the socket was
      // the one transport where the order was inverted.
      const membership = await pool.query(
        "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
        [flockId, user.id]
      );
      if (membership.rows.length === 0) {
        socket.emit('error', { message: "You're no longer in this plan." });
        return;
      }

      // ALREADY STORED? A retry of a send whose echo was lost (earlierSend).
      // Asked after membership, so somebody who has left is still told so,
      // and before the screen below, which is billed.
      const earlier = await earlierSend('flock', user.id, clientId, flockId);
      if (earlier && earlier.row) {
        socket.emit('new_message', earlierCopy(earlier.row, user.name, clientId));
        return;
      }
      const storedClientId = earlier ? null : clientId;

      if (imageCheck) {
        // Round 16: an image send was charged the same single token as a
        // one-word text message, and an image is not the same thing. Each one
        // costs a PAID Google Vision call (utils/moderation.js), a row holding
        // up to CHAT_IMAGE_MAX_BYTES, and that payload again for every
        // recipient. The socket path allowed 2 per second of a far larger
        // payload with no separate ceiling at all. Its own bucket, so photos are
        // metered as photos and normal chat is unaffected.
        //
        // WHAT THE REST TWIN ACTUALLY HAS. This comment used to say the REST
        // side was "capped by the body limit in server.js and 300 requests per
        // 15 minutes", and both halves were wrong. apiLimiter is 3000 per 15
        // minutes, not 300 — 200 requests a minute, per ADDRESS — so the number
        // that made REST look already handled overstated the protection by a
        // factor of ten, and that misreading is a direct cause of the hole
        // server.js's billed-image limiter was later written to close. There is
        // now a real per-image meter on that side: imageSpendLimiter in
        // server.js charges IMAGE_SCREENS_PER_WINDOW screens per window, keyed
        // on the verified ACCOUNT rather than the address, deliberately mirrored
        // off this very call site. __tests__/imageSpendLimits.test.js reads both
        // files and fails if one number moves without the other, so do not
        // change the literals below without reading it.
        //
        // The format and size checks are deliberately AHEAD of this bucket:
        // refusing a malformed or oversized frame costs nothing, so it should
        // not consume a token the user needs for a photo that would work.
        if (!allowEvent(socket, 'send_image', 10, 60_000)) {
          socket.emit('error', { message: 'Slow down a moment.' });
          return;
        }
        const verdict = await moderateImage(image_url, { userId: user.id });
        if (!verdict.allowed) {
          socket.emit('error', { message: imageRejectionMessage(verdict) });
          return;
        }
      }
      // The thumbnail rides only when its full image passed; moderated like
      // it, dropped on any failure. routes/messages.js documents the rule.
      let safeThumb = null;
      if (imageCheck) {
        const rawThumb = readImageThumb(data && data.thumb_url);
        if (rawThumb) {
          try {
            const thumbVerdict = await moderateImage(rawThumb, { userId: user.id });
            if (thumbVerdict.allowed) safeThumb = sanitizeStoredImage(rawThumb);
          } catch { /* no thumbnail */ }
        }
      }

      // Venue cards carry sender-controlled text and photo URLs — same
      // sanitizing as the REST path (round 8).
      const venueCheck = sanitizeVenueData(venue_data);
      if (!venueCheck.ok) {
        socket.emit('error', { message: VENUE_REJECTED_MESSAGE });
        return;
      }

      // SECURITY: a reply may only reference a message from THIS flock.
      // Without the flock_id predicate any member could quote an arbitrary
      // message id and have its text fanned out to everyone here, which is a
      // cross-flock read through a field the sender controls. is_hidden and
      // sender_deleted_at ride along for the reason the DM twin gives further
      // down: this SELECT returns message_text and the row is fanned out
      // verbatim, so a reply to an unsent message would re-broadcast the exact
      // words unsend had just removed.
      //
      // Normalized with asId like every other id on this handler. A
      // non-numeric value would otherwise throw inside the query and drop the
      // whole message with nothing said to the sender, which is the failure
      // round 16 fixed on the DM side.
      //
      // LEFT JOIN, not the DM twin's inner JOIN: messages.sender_id is ON
      // DELETE SET NULL, so an inner join would refuse a reply to a departed
      // member's message and the socket would answer "no longer there" for a
      // message that is plainly still on screen.
      const replyToId = reply_to_id === undefined || reply_to_id === null ? null : asId(reply_to_id);
      let replyRow = null;
      if (reply_to_id !== undefined && reply_to_id !== null && replyToId === null) {
        // A reply target that is not an id at all. The DM twin answers this
        // with a bare `return`, which is the SILENT DROP that this file's own
        // parity suite lists as defect 4: the sender watches their message
        // disappear and is told nothing. The REST twin answers 400 through its
        // validator, so saying it here is the parity-preserving choice, not a
        // divergence. The DM side keeps its bare return until somebody fixes
        // it there on purpose rather than as a side effect of this change.
        socket.emit('error', { message: 'That message is no longer there to reply to.' });
        return;
      }
      if (replyToId) {
        // sender_banned rides in the same statement for replyCopies below: a
        // banned author's words are withheld from every live copy.
        const replyResult = await pool.query(
          `SELECT m.id, m.message_text, m.message_type, m.sender_id, u.name AS sender_name,
                  u.is_banned IS TRUE AS sender_banned
             FROM messages m
             LEFT JOIN users u ON u.id = m.sender_id
            WHERE m.id = $1 AND m.flock_id = $2
              AND m.is_hidden IS NOT TRUE AND m.sender_deleted_at IS NULL`,
          [replyToId, flockId]
        );
        replyRow = replyResult.rows[0] || null;
        if (!replyRow) {
          // Foreign, hidden, unsent, or nonexistent target. Same sentence as
          // the branch above, because from the sender's side it is the same
          // event: the thing they tried to quote is not available to quote.
          socket.emit('error', { message: 'That message is no longer there to reply to.' });
          return;
        }
      }

      // THE SENDER IS ASKED AGAIN AFTER THE SCREEN. Membership was checked
      // before moderateImage, which can take seconds, and a ban written in that
      // time changed nothing: the row was stored and went out to every member.
      // A ban disconnects the banned account's sockets, but a handler already
      // running carries on. Only an image send waits long enough for this to
      // matter, so only it asks, as send_dm asks about its pair, and a banned
      // sender gets the answer the session check gives a banned account.
      if (imageCheck) {
        const senderBan = await pool.query('SELECT 1 FROM users WHERE id = $1 AND is_banned IS TRUE', [user.id]);
        if (senderBan.rows.length > 0) {
          revokeSession(socket, 'account_suspended');
          return;
        }
      }

      // Persist to database (membership was verified above, before the billed
      // image screen)
      const result = await pool.query(
        `INSERT INTO messages (flock_id, sender_id, message_text, message_type, venue_data, image_url, thumb_url, reply_to_id, client_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (sender_id, client_id) WHERE client_id IS NOT NULL DO NOTHING
         RETURNING *`,
        [
          flockId,
          user.id,
          message_text,
          safeType,
          venueCheck.data ? JSON.stringify(venueCheck.data) : null,
          // imageCheck is non-null exactly when a (validated, moderated) image
          // is present. Stored with its MIME re-typed from the sniffed bytes —
          // see restampImageMime above; the REST twin does the same.
          imageCheck ? sanitizeStoredImage(image_url) : null,
          safeThumb,
          replyToId,
          storedClientId,
        ]
      );
      // NOTHING WRITTEN: the same send, arriving twice at once (a retry sent
      // while the first copy was still being screened), and the other copy
      // got its row in between the question above and this insert. That copy
      // delivers it; this one answers its sender with the row and stops.
      if (result.rows.length === 0) {
        const twin = await earlierSend('flock', user.id, clientId, flockId);
        if (twin && twin.row) socket.emit('new_message', earlierCopy(twin.row, user.name, clientId));
        else socket.emit('error', { message: 'Failed to send message' });
        return;
      }

      // The thumbnail, not the photo, on every copy that follows.
      const message = toLiveImageShape(result.rows[0]);
      message.sender_name = user.name;
      // Oversized base64 avatars fan out to every member on every message —
      // drop them from the payload instead of amplifying them (REVIEW-ROUND5)
      message.sender_image =
        (user.profile_image_url && user.profile_image_url.length <= 12000)
          ? user.profile_image_url
          : null;
      message.reactions = [];
      if (replyRow) {
        // sender_id and sender_banned were selected for replyCopies below.
        // sender_banned is not part of the quote's shape; sender_id is, on
        // this path, the REST twin and the history read alike, so a live
        // reply and a reloaded one are the same five fields. The client reads
        // it to take a blocked person's words out of a quote of a message it
        // never loaded (routes/messages.js, the history hydrate, says more).
        message.reply_to = {
          id: replyRow.id,
          message_text: replyRow.message_text,
          message_type: replyRow.message_type,
          sender_id: replyRow.sender_id,
          sender_name: replyRow.sender_name,
        };
      }

      // Fan out per-member instead of to the whole room, so mutual blocks are
      // honored live (the room broadcast let blocked users inject messages
      // into their blocker's open client — HTTP history filters them, sockets
      // didn't). Sender always gets their own echo.
      //
      // Declared outside the try so the fail-closed echo in its catch can tell
      // whether the quote's audience was ever decided.
      let copyFor = null;
      try {
        const flockInfo = await pool.query('SELECT name FROM flocks WHERE id = $1', [flockId]);
        const flockName = flockInfo.rows[0]?.name || 'Flock';
        const members = await pool.query(
          "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted' AND user_id != $2",
          [flockId, user.id]
        );
        const invisible = new Set(await getInvisibleUserIds(user.id));
        // A QUOTE IS A SECOND PATH TO A BLOCKED OR BANNED MEMBER'S WORDS, and
        // it needs its own answer here because the fan-out below sends ONE
        // payload object to everybody. `invisible` is the SENDER's set and
        // decides who receives the message at all; copyFor decides who
        // receives the QUOTE. Members who cannot see the quoted sender get the
        // reply with the quote cut out rather than not getting the reply. The
        // rule is replyCopies, shared with the REST twin so the two transports
        // cannot part again. Asked inside this try (the REST twin asks it just
        // before its answer, which goes to the sender): the row is already
        // stored, so a question that cannot be answered costs the live
        // delivery (members read the message from history, which drops the
        // quote per viewer) and never a "Failed to send" about a message that
        // was sent.
        //
        // Asked beside it: whether the sender is STILL a member. The check at
        // the top of this handler ran before the image screen, which can take
        // seconds, and an account that left the plan in that time must not
        // have the row delivered to its other devices (see the echo below).
        const [copyForSend, stillMember] = await Promise.all([
          replyCopies(message, replyRow),
          verifyMembership(flockId, user.id),
        ]);
        copyFor = copyForSend;
        const preview = (message_text || '').substring(0, 100);
        // The echo carries 'sent' and only the echo does: the fan-out copies
        // below reach people this message is not from, and a receipt on
        // somebody else's row is a receipt about nothing. Same rule as the
        // REST twin in routes/messages.js.
        //
        // THE SENDER'S COPY IS CUT BY THE SAME RULE AS EVERYONE ELSE'S. A
        // reply_to_id is a number the client sends, so it can name a message
        // whose author is banned, or on the other side of a block from the
        // sender, and the reply lookup above does not ask. The history read
        // withholds that quote from the sender; the echo handed it straight
        // back, so replying was a way to read words the sender may not see.
        //
        // TO THE WHOLE SENDING ACCOUNT, not this socket alone, the way send_dm
        // has echoed since the guest and DM audit. The member query above
        // leaves the sender out on purpose, so this echo was the only copy the
        // account got, and it reached the phone that sent and nothing else: a
        // laptop open on the same chat never saw the message until it read the
        // history again. The sending socket is in its own user room, so it
        // still gets exactly one copy, and the client id says which bubble.
        // An account that has left the plan meanwhile gets it on this socket
        // only, which already holds the bubble, and nowhere else.
        const echo = ownEcho(copyFor(user.id), clientId, { status: 'sent' });
        if (stillMember) io.to(`user:${user.id}`).emit('new_message', echo);
        else socket.emit('new_message', echo);
        for (const m of members.rows) {
          if (invisible.has(m.user_id)) continue;
          io.to(`user:${m.user_id}`).emit('new_message', copyFor(m.user_id));
          // Floating promise: a rejection here is an UNHANDLED rejection, which
          // Node 18+ turns into a process exit — the enclosing try only catches
          // what it awaits. The DM path already guards this way.
          // senderId lets the release re-check a block or a ban on the
          // sender; messageId lets it re-check the row (pushHelper
          // contentGoneFor). Without both, a push held for quiet hours
          // delivered hidden text from a blocked or banned account.
          pushIfOfflineDebounced(io, m.user_id,
            `${user.name} in ${flockName}`,
            preview,
            { type: 'flock_message', flockId: String(flockId), senderId: String(user.id), messageId: String(message.id) }
          ).catch(() => {});
        }

        // DELIVERY, on the way out — the socket twin of the block in
        // routes/messages.js, and the same three rules. A member with a live
        // socket just took the emit, so the bytes reached a device. One UPDATE
        // over the online members, not one per member. The receipt goes to the
        // sender alone, because telling the rest of the room would need each
        // reader's own block list and the sender's is already in hand.
        //
        // Its own try/catch rather than the fan-out's: the fan-out catch below
        // fails CLOSED and tells the sender live delivery is delayed, which is
        // the right answer for a message that did not go out and a false alarm
        // for a receipt that did not.
        try {
          const online = members.rows
            .map((m) => m.user_id)
            .filter((id) => !invisible.has(id) && deliveredToLiveSocket(io, id));
          if (online.length > 0) {
            const moved = await pool.query(
              `UPDATE flock_members
                  SET last_delivered_message_id = $3
                WHERE flock_id = $1 AND user_id = ANY($2::int[]) AND status = 'accepted'
                  AND last_delivered_message_id < $3
                RETURNING user_id, last_delivered_message_id, last_opened_message_id, id AS seat_id`,
              [flockId, online, message.id]
            );
            for (const row of moved.rows) {
              io.to(`user:${user.id}`).emit('flock_read',
                flockReadPayload(flockId, row.user_id, null, row));
            }
          }
        } catch (receiptErr) {
          console.error('Flock delivery receipt error:', receiptErr.message);
        }
      } catch (fanoutErr) {
        // FAIL CLOSED (round 3): broadcasting to the room here would deliver
        // to blocked users exactly when the block filter is unavailable. The
        // message is persisted; other members get it from history on refresh.
        console.error('Message fan-out error (flock msg):', fanoutErr.message);
        // The sending socket only, as before: in this state every other
        // device, the sender's own included, reads the row from history the
        // way the rest of the flock does. The client id still rides so the
        // bubble that sent it is the one that settles. The quote rides only
        // if its audience was decided before the failure; otherwise it is
        // withheld from the sender too, the way it is from everybody.
        socket.emit('new_message', ownEcho(copyFor ? copyFor(user.id) : quoteWithheld(message), clientId));
        socket.emit('error', { message: 'Message saved, but live delivery is delayed.' });
      }
    } catch (err) {
      console.error('send_message error:', err);
      socket.emit('error', { message: 'Failed to send message' });
    }
  });

  // --- Typing indicators ---

  // Round 23: both normalized with asId — see vote_venue's round 16 note. The
  // raw value was echoed to EVERY member's client: Postgres trims whitespace
  // casting to int, so '7' padded with kilobytes of spaces passed membership
  // for flock 7 and was then fanned out verbatim at 60 events per 10s — junk
  // amplification by member count, in a payload App.js discards anyway because
  // it compares flockId with === against the integer id.
  //
  // THE FLOCKS AND DM PEERS THIS SOCKET HAS SAID "TYPING" TO AND NOT YET
  // "STOPPED", so the disconnect below can say it for them. The app sends the
  // stop from a two second idle timer, and a phone that locks, loses signal or
  // is swiped away mid-sentence never runs that timer: the other side kept
  // "Maya is typing" on screen until they left the chat. Per socket, like
  // dmSharingWith, so a socket only ever ends what it started.
  const typingInFlocks = new Set();
  const typingToPeers = new Set();

  socket.on('typing', async (rawFlockId) => {
    if (!allowEvent(socket, 'typing', 60, 10_000)) return;
    const flockId = asId(rawFlockId);
    if (flockId === null) return;
    if (!(await verifyMembership(flockId, user.id))) return;
    // A socket that went while the check was awaited has no disconnect left to
    // take this back, so it announces nothing.
    if (socket.disconnected) return;
    typingInFlocks.add(flockId);
    await emitToFlockExcludingBlocked(io, flockId, user.id, 'user_typing', {
      userId: user.id,
      name: user.name,
      flockId,
    });
  });

  socket.on('stop_typing', async (rawFlockId) => {
    if (!allowEvent(socket, 'typing', 60, 10_000)) return;
    const flockId = asId(rawFlockId);
    if (flockId === null) return;
    typingInFlocks.delete(flockId);
    if (!(await verifyMembership(flockId, user.id))) return;
    await emitToFlockExcludingBlocked(io, flockId, user.id, 'user_stopped_typing', {
      userId: user.id,
      flockId,
    });
  });

  // --- Venue voting ---

  socket.on('vote_venue', async (data) => {
    // Set once the vote has committed: from there on a failure is the tally's,
    // not the vote's (see the catch below).
    let committed = false;
    try {
      if (!allowEvent(socket, 'vote_venue', 30, 10_000)) return;
      // Round 16: `new_vote` has two producers — this handler and
      // routes/venues.js — and they disagreed on the shape of `flockId`. The
      // REST route sends `parseInt(flockId, 10)`; this one echoed whatever came
      // off the wire. App.js matches with `f.id !== data.flockId`, a strict
      // comparison against the integer id the API gave it, so a socket vote
      // carrying "42" produced an event every client silently discarded. Same
      // reasoning applies to select_venue and flock_invite_response below.
      const flockId = asId(data?.flockId);
      const venue_name = stripHtml(typeof data.venue_name === 'string' ? data.venue_name.trim() : '');
      // Round 9: the vote name is persisted and broadcast to the whole flock,
      // so it needs the same screen every other user-writable field gets.
      // 255 matches the VARCHAR(255) venue_id columns.
      const venue_id = typeof data.venue_id === 'string' ? data.venue_id.slice(0, 255) : null;

      // Validate inputs
      if (!flockId || !venue_name) {
        socket.emit('error', { message: 'Venue name is required' });
        return;
      }
      if (venue_name.length > 255) {
        socket.emit('error', { message: 'Venue name too long' });
        return;
      }
      // Google's text is screened as Google's text; see moderateVenueText.
      if (!moderateVenueText(venue_name, venue_id).allowed) {
        socket.emit('error', { message: VENUE_TEXT_REJECTED_MESSAGE });
        return;
      }

      if (!(await verifyMembership(flockId, user.id))) {
        socket.emit('error', { message: "You're no longer in this plan." });
        return;
      }

      const closed = await votingClosedReason(flockId);
      if (closed) {
        socket.emit('error', { message: closed });
        return;
      }

      // One vote per user per flock. The unique key is
      // (flock_id, user_id, venue_name), so a plain INSERT let one person
      // accumulate a vote on every venue they ever tapped: switching picks
      // never cleared the previous row (round 10). Delete-then-insert in one
      // transaction, mirroring the REST route and the DM vote handler.
      //
      // Round 11: the transaction had no lock, so two rapid switches could both
      // DELETE before either INSERTed and both commit — the unique key is per
      // venue name, so the member ends up with two live votes. Serialize per
      // (flock, user) with the same advisory lock the REST route takes.
      const voteClient = await pool.connect();
      try {
        await voteClient.query('BEGIN');
        await voteClient.query(
          "SELECT pg_advisory_xact_lock(hashtext('flockvote:' || $1::text || ':' || $2::text))",
          [String(flockId), String(user.id)]
        );
        // Then the plan's row, before the old vote row goes, so a plan delete
        // and this switch queue rather than deadlock (routes/venues.js
        // VOTE_PLAN_LOCK_SQL, the same statement the REST vote takes).
        await voteClient.query(VOTE_PLAN_LOCK_SQL, [flockId]);
        await voteClient.query(
          'DELETE FROM venue_votes WHERE flock_id = $1 AND user_id = $2 AND venue_name <> $3',
          [flockId, user.id, venue_name]
        );
        const voted = await voteClient.query(
          // Round 16: COALESCE, matching the REST route. Plain
          // `venue_id = EXCLUDED.venue_id` let a re-vote that arrived without a
          // place id (the client re-sends its current pick whenever the tally
          // changes) NULL out an id the row already had — which is how rows for
          // one venue ended up with mixed ids in the first place.
          //
          // WRITTEN ONLY WHILE THE PLAN IS OPEN. votingClosedReason ran before
          // this transaction, on the pool, so a cancel landing between it and
          // this statement still recorded a vote on a plan that had just
          // closed. The write reads the plan's status in the same statement,
          // so it decides for itself; an empty write is read back below.
          `INSERT INTO venue_votes (flock_id, user_id, venue_name, venue_id)
           SELECT $1::int, $2::int, $3::text, $4::text
            WHERE EXISTS (SELECT 1 FROM flocks WHERE id = $1::int AND status NOT IN ('completed', 'cancelled'))
           ON CONFLICT (flock_id, user_id, venue_name)
           DO UPDATE SET venue_id = COALESCE(EXCLUDED.venue_id, venue_votes.venue_id)`,
          [flockId, user.id, venue_name, venue_id]
        );
        if (voted.rowCount === 0) {
          // Nothing written means the plan closed or vanished under the
          // vote, or its status could not be read as open. Whatever the
          // reason, a transaction whose write did not land is not
          // committed: the DELETE above goes back with it, so the vote the
          // caller had stays. The reason is read on this client rather than
          // the pool, so a burst of refused votes cannot hold every
          // connection while each waits for one more.
          await voteClient.query('ROLLBACK');
          const closedNow = await votingClosedReason(flockId, voteClient);
          socket.emit('error', {
            message: closedNow || 'The plan changed while your vote was being saved. Try again.',
          });
          return;
        }
        await voteClient.query('COMMIT');
        committed = true;
      } catch (txErr) {
        await voteClient.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        voteClient.release();
      }

      // Fetch updated vote tallies (ids kept internally so each recipient's
      // blocked users can be stripped from the names list — round 5)
      // Round 16: this grouped by (venue_name, venue_id). The unique key on
      // venue_votes is (flock_id, user_id, venue_name) — venue_id is NOT part
      // of it, and it is nullable — so two members voting for the same place
      // from different entry points (one row carries the Google place id, one
      // carries NULL) produced TWO groups with the same name. The flock then
      // saw "Joe's Bar 1" twice instead of "Joe's Bar 2", and the winner of a
      // vote could be a venue with fewer real supporters. Group by the name
      // alone (the thing the unique key is actually on) and keep one non-null
      // id as the group's representative.
      //
      // ROUND 18 — `new_vote` HAS TWO PRODUCERS AND THEY COUNTED DIFFERENTLY.
      // routes/venues.js collectVoteRows/tailorVotes builds the same event, and
      // opens with "every tally in this file comes from here so the REST
      // responses, the socket broadcasts and the GET all agree". They did not
      // agree, because this is a second tally that the file's comment does not
      // know about. Four differences, all visible on a phone:
      //
      //   - DEPARTED MEMBERS. Round 17 gave the REST tally a join on an
      //     accepted flock_members row, because POST /:id/leave deletes the
      //     membership and nothing else: a vote outlived its voter, their name
      //     stayed in the list, and they could not withdraw it (DELETE /vote
      //     requires membership). That is a public tally anyone can skew by
      //     joining, voting and leaving from a second account — and the winning
      //     venue is where the flock actually goes. The live path had none of
      //     it, so the skew simply worked over the socket instead.
      //   - GUEST VOTES. The REST tally adds guest-link votes (filtered by the
      //     guest_rsvps takedown flag) and surfaces guest_count so the UI can
      //     say "+2 guests"; venues only guests have voted for still appear.
      //     This one ignored guests entirely, so the live bars and the bars
      //     after a refresh ranked venues differently.
      //   - vote_count was `COUNT(*)`, which node-pg returns as a STRING for a
      //     bigint, while the REST payload's is a number.
      //   - the field guest_count was simply absent from this payload.
      //
      // That round closed the four gaps by copying the SQL and the arithmetic
      // in here, and said the real fix was for both producers to share one
      // module. It is shared now: the tally below IS routes/venues.js's
      // collectVoteRows and tailorVotes, imported at the top of this file, so
      // there is no second copy left to drift. The copy had already drifted
      // once more before it was removed - see the next note.
      //
      // ONE TALLY, NOT TWO. This used to carry its own CTE over venue_votes and
      // guest_votes and its own arithmetic, under a comment saying "same wire
      // shape as routes/venues.js tailorVotes". The shape matched; the numbers
      // did not. routes/venues.js caps guest weight at the member turnout
      // (guestCap) and breaks ties toward members, which is the defence
      // against one invite-link holder minting fifty guest RSVPs and steering
      // the vote. This handler added guest_count raw, so the same flock got one
      // ranking from GET /votes and a different one from the live event. No
      // shipped client emits vote_venue today, which is why it went unnoticed;
      // it is fixed before a second client exists rather than after.
      const rows = await collectVoteRows(flockId);

      const members = await pool.query(
        "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted'",
        [flockId]
      );
      const memberIds = members.rows.map(r => r.user_id);
      const blockRows = memberIds.length
        ? await pool.query(
            'SELECT blocker_id, blocked_id FROM user_blocks WHERE blocker_id = ANY($1::int[]) OR blocked_id = ANY($1::int[])',
            [memberIds]
          )
        : { rows: [] };
      const invisibleOf = (uid) => {
        const s = new Set();
        for (const b of blockRows.rows) {
          if (b.blocker_id === uid) s.add(b.blocked_id);
          if (b.blocked_id === uid) s.add(b.blocker_id);
        }
        return s;
      };
      // Per recipient, `mine` included: which row holds that recipient's own
      // vote, which a names array cannot say (routes/venues.js tailorVotes).
      // And each option's deal as that recipient's venue page would lead with
      // it, from the same read the REST vote makes (routes/venues.js
      // voteDealsFor): a drink deal goes only to a member we know is 21.
      const dealsOf = await voteDealsFor(rows, [...memberIds, user.id]);
      const tailor = (invisible, viewerId) => tailorVotes(rows, invisible, { viewerId, deals: dealsOf(viewerId) });

      socket.emit('new_vote', { flockId, voter: { userId: user.id, name: user.name }, venue_name, votes: tailor(invisibleOf(user.id), user.id) });
      for (const uid of memberIds) {
        if (uid === user.id) continue;
        const invisible = invisibleOf(uid);
        if (invisible.has(user.id)) continue;
        io.to(`user:${uid}`).emit('new_vote', { flockId, voter: { userId: user.id, name: user.name }, venue_name, votes: tailor(invisible, uid) });
      }

      // This path writes the same venue_votes rows as POST /:id/vote, so it can
      // be the vote that finishes the group's, and the host hears it the same
      // way (routes/venues.js notifyHostVotesIn: once per plan, never throws,
      // no database work when push is not configured).
      await notifyHostVotesIn(io, flockId, user.id, rows);
    } catch (err) {
      console.error('vote_venue error:', err);
      // A vote that committed is saved, whatever the tally read after it did;
      // telling the voter it failed is the lie routes/venues.js
      // tallyAfterCommit stopped telling on the REST path.
      if (!committed) socket.emit('error', { message: 'Failed to vote' });
    }
  });

  // --- Location sharing ---

  // THE FLOCKS THIS SOCKET HAS SENT A POSITION INTO, so the disconnect can end
  // those shares whether or not the socket still holds the flock's room. The
  // disconnect used to announce a stop only for the rooms it was leaving, and
  // update_location never needed the room: a share from a socket that was not
  // on that chat (or whose phone beside it still held the room) ended with no
  // stop at all. Per socket, like dmSharingWith; a stop takes its flock out.
  const flocksSharedHere = new Set();

  socket.on('update_location', async (data) => {
    try {
      if (!allowEvent(socket, 'update_location', 30, 10_000)) return;
      const { lat, lng } = data || {};
      const flockId = asId(data?.flockId); // round 23 — see vote_venue

      // Round 16: see isLatLng — `typeof NaN === 'number'`, so NaN/Infinity
      // used to reach every member's map as a JSON `null`.
      if (flockId === null || !isLatLng(lat, lng)) return;
      // Where this share stood when the tick arrived: a stop announced while
      // the reads below are awaited moves it, and the tick is then dropped
      // (markShareEnded has why).
      const endMark = shareEndMark(flockId, user.id);
      if (!(await verifyMembership(flockId, user.id))) {
        // A POSITION FROM SOMEBODY WHO IS NO LONGER A MEMBER IS A SHARE THAT
        // HAS ENDED. The leave and delete routes announce that themselves, but
        // a membership can also end on a path that does not (an account
        // deletion takes the plans its owner created with it), and the app
        // keeps sending positions for a plan it no longer has. Whoever is
        // still recorded as holding this pin is told now, from memory, so a
        // stranger's position for a flock they never shared in costs nothing.
        await announceFlockShareEnded(io, user.id, flockId, { roster: false });
        return;
      }

      // Exact coordinates never reach blocked users (round 3). Per-member
      // fan-out instead of room broadcast; fails closed by construction.
      //
      // ONE ROUND TRIP FOR THE TWO READS (latency audit, 2026-09-12). A
      // share is a session, not an event: the client emits this on a
      // ten-second interval for the whole walk to the venue, and the handler
      // used to pay THREE serial round trips on every tick - membership,
      // then the roster, then the block/ban set. The roster read takes only
      // flockId and the block read only user.id, neither reads the other's
      // rows, and both are consumed below after both have resolved, so they
      // are one concurrent round trip rather than two. Nothing a peer
      // receives moves. Promise.all attaches a handler to both promises, so
      // a failing read is still caught below instead of escaping as an
      // unhandled rejection.
      //
      // WHY THERE IS NO CACHE HERE, which is the obvious next step and is
      // refused on purpose. dm_share_location answers the same question out
      // of a 30-second pair cache, and it may: creating a block INVALIDATES
      // that cache (invalidateBlockCache, called from the block route),
      // which is round 5's rule - a fresh block must invalidate a cache on
      // live coordinates, never be waited out. A Map private to this file
      // has nothing the block route can reach, so a cached block/ban set
      // here would keep exact coordinates flowing to somebody who had just
      // blocked the sharer. The roster half is worse: the note above
      // emitToFlockMembers says what makes this per-member fan-out safe is
      // that membership is re-read AT EMIT TIME, and routes/flocks.js
      // revokes a departed member's rooms the moment their membership ends,
      // so a cached roster would feed pins to somebody who had just left the
      // plan. A cached SET of both, with an invalidation hook the block
      // route can call, belongs in utils/blocks.js beside
      // isBlockedBetweenCached if it is ever wanted - not here.
      //
      // The membership gate above stays first and stays uncached for the
      // reason it always was: a non-member's packet costs one statement and
      // nothing downstream.
      const [members, invisibleIds] = await Promise.all([
        pool.query(
          "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted' AND user_id != $2",
          [flockId, user.id]
        ),
        getInvisibleUserIds(user.id),
      ]);
      const invisible = new Set(invisibleIds);
      // The flock rides along. The client keeps one map of positions for the
      // whole session, and without this a member of two flocks saw the
      // people sharing in one of them counted as "here" in the other's chat.
      // The stop already carries it (member_stopped_sharing below).
      const payload = { userId: user.id, name: user.name, lat, lng, flockId, timestamp: Date.now() };
      // "ON MY WAY" RIDES ON THE PIN. A position may say what the person is
      // doing with it: intent ('omw' or 'need_ride'), how they are travelling
      // (walk / drive / transit) and, for a car, spare seats. The chat's
      // who-is-here card turns that into "Sam, about 8 min, driving, 2 seats".
      // Three rules keep it honest. Each field is copied only when it is
      // exactly one of the allowed values, so junk is dropped rather than
      // forwarded and a packet with none of them is byte-identical to what it
      // was before (socketEventAuthz pins the six-key shape of a plain share).
      // Seats travel only with a car. And nothing here widens the audience:
      // the fields go through the same per-member fan-out above that already
      // keeps coordinates from blocked peers, so "I need a ride" reaches
      // exactly the people the pin reaches.
      const travel = data && typeof data === 'object' ? data : {};
      if (travel.intent === 'omw' || travel.intent === 'need_ride') payload.intent = travel.intent;
      if (travel.mode === 'walk' || travel.mode === 'drive' || travel.mode === 'transit') payload.mode = travel.mode;
      if (payload.mode === 'drive' && Number.isInteger(travel.seats) && travel.seats >= 0 && travel.seats <= 8) {
        payload.seats = travel.seats;
      }
      // THE SOCKET MAY HAVE GONE WHILE THE READS ABOVE WERE AWAITED, the race
      // dm_share_location guards against the same way. The disconnect handler
      // announces the stop for this flock; a tick that resumed after it would
      // put the position back on every map with no stop left to follow it.
      if (socket.disconnected) return;
      // And the same race with every other way a share ends: the sharer's own
      // stop, their leaving the plan, the plan being deleted. Each marks the
      // share before announcing it, so a mark that moved during the reads
      // means the maps were already told, and this position is not sent.
      if (shareEndMark(flockId, user.id) !== endMark) return;
      const audience = [];
      for (const m of members.rows) {
        if (invisible.has(m.user_id)) continue;
        io.to(`user:${m.user_id}`).emit('location_update', payload);
        audience.push(m.user_id);
      }
      // Whoever was shown this pin and is not in this tick's audience (a block
      // either way since the last tick, a departure from the plan, a ban) is
      // told the share ended for them, now, rather than left holding the last
      // position until the sharer stops. See flockPinHolders.
      for (const id of replacePinHolders(flockId, user.id, audience)) {
        io.to(`user:${id}`).emit('member_stopped_sharing', { userId: user.id, flockId });
      }
      flocksSharedHere.add(flockId);
    } catch (err) {
      console.error('update_location error:', err.message);
    }
  });

  socket.on('stop_sharing_location', async (data) => {
    // Round 16: update_location right above is metered at 30/10s; its
    // counterpart had no limit while doing the same verifyMembership query, so
    // it was the unmetered way to make the server run a query per packet.
    //
    // Round 16, second pass: its OWN bucket, not update_location's. Sharing one
    // meant a client streaming location at the allowed rate had already spent
    // the budget by the time it wanted to stop, so the "stop" was dropped and
    // every peer kept a stale pin on the map — a privacy regression introduced
    // by a rate limit meant to prevent load.
    if (!allowEvent(socket, 'stop_sharing_location', 30, 10_000)) return;
    const flockId = asId(data?.flockId); // round 23 — see vote_venue
    if (flockId === null) return;
    flocksSharedHere.delete(flockId);
    // Marked before the membership check below is awaited, so a tick already
    // in flight is dropped from this moment, not from when the stop goes out.
    markShareEnded(flockId, user.id);
    try {
      // Round 13: the ROSTER half of the stop needs a membership, or any
      // authenticated user could fire `member_stopped_sharing` at every member
      // of any flock whose id they guessed. The recorded holders do not: they
      // are the people this account's own pin was handed to, so a stop can
      // only ever clear the caller's own position, and it has to reach them
      // even when the membership that put it there has since ended. A lookup
      // that fails reads as "not a member", which still tells the holders.
      let member = false;
      try {
        member = await verifyMembership(flockId, user.id);
      } catch (err) {
        console.error('stop_sharing_location membership error:', err.message);
      }
      await announceFlockShareEnded(io, user.id, flockId, { roster: member });
    } catch (err) {
      console.error('stop_sharing_location announce error:', err.message);
    }
  });

  // --- Friend request events ---

  // These events only RELAY state that the REST endpoints already persisted —
  // the DB row is verified first, so a bare socket emit can't fabricate a
  // friend request or response that never happened (round 4).
  //
  // Round 16: verifying the row was not enough. A friendship row stays
  // 'pending' until the recipient answers, and re-emitting is free — so one
  // attacker with ONE legitimately pending request could re-fire this at the
  // event budget (20 per 10s per socket, more per account) and ring the
  // victim's client indefinitely. The victim's only escape was to accept or
  // decline, i.e. to interact with their harasser. Nothing is written, so the
  // write budgets never covered it.
  //
  // The fix is a per-PAIR delivery ceiling rather than a tighter rate limit:
  // the event carries no new information the second time, because it announces
  // a state transition that has already happened. One delivery per pair per
  // transition is exactly right. See alreadyRelayed at module scope — it is
  // deliberately NOT per-socket, because a socket id is free and reconnecting
  // would otherwise reset the ceiling, which is the exact bypass the rate
  // buckets at the top of this file were rewritten to close.
  socket.on('friend_request_sent', async (data) => {
    if (!allowEvent(socket, 'friend_event', 20, 10_000)) return;
    const toUserId = asId(data?.toUserId);
    if (toUserId === null || toUserId === user.id) return;
    // Checked BEFORE the two queries, so a flood costs nothing downstream.
    if (alreadyRelayed(`req|${user.id}|${toUserId}`, user.id)) return;
    if (await isBlockedBetween(user.id, toUserId)) return;
    const row = await pool.query(
      `SELECT 1 FROM friendships WHERE requester_id = $1 AND addressee_id = $2 AND status = 'pending'`,
      [user.id, toUserId]
    );
    if (row.rows.length === 0) return;
    // One event, one shape, whichever transport sent it: the REST doors in
    // routes/friends.js carry the sender's photo (Add Friends rebuild,
    // 2026-11-23), so the relay does too. ownAvatar answers null rather than
    // throwing, so a failed read never drops the event.
    io.to(`user:${toUserId}`).emit('friend_request_received', {
      fromUserId: user.id,
      fromUserName: user.name,
      fromUserImage: await ownAvatar(user.id),
    });
  });

  socket.on('friend_request_response', async (data) => {
    if (!allowEvent(socket, 'friend_event', 20, 10_000)) return;
    const { action } = data || {}; // action: 'accepted' | 'declined'
    const toUserId = asId(data?.toUserId);
    if (toUserId === null || toUserId === user.id || !['accepted', 'declined'].includes(action)) return;
    // An answered request is just as re-emittable as a pending one: 'accepted'
    // is a terminal state, so this would relay forever otherwise.
    if (alreadyRelayed(`res|${user.id}|${toUserId}|${action}`, user.id)) return;
    if (await isBlockedBetween(user.id, toUserId)) return;
    // The claimed outcome must match the persisted friendship state.
    const row = await pool.query(
      `SELECT 1 FROM friendships WHERE requester_id = $1 AND addressee_id = $2 AND status = $3`,
      [toUserId, user.id, action]
    );
    if (row.rows.length === 0) return;
    io.to(`user:${toUserId}`).emit('friend_request_responded', {
      fromUserId: user.id,
      fromUserName: user.name,
      action,
    });
  });

  // --- Flock invite events ---

  socket.on('flock_invite', async (data) => {
    try {
      if (!allowEvent(socket, 'flock_invite', 10, 10_000)) return;
      const { invitedUserIds } = data || {};
      const flockId = asId(data?.flockId); // round 23 — see vote_venue
      if (flockId === null || !Array.isArray(invitedUserIds) || invitedUserIds.length === 0 || invitedUserIds.length > 25) return;

      if (!(await verifyMembership(flockId, user.id))) {
        socket.emit('error', { message: "You're no longer in this plan." });
        return;
      }

      // Relay persisted state only (round 5): each target must actually hold
      // an 'invited' membership row — otherwise any member could spoof-flood
      // invite toasts to arbitrary user ids.
      //
      // And the target must take plan invites from this sender (migration
      // 133). The toast names the sender as the one who invited them, so an
      // account that takes invites from friends only hears it from a friend or
      // not at all, even when a friend's invite is what put the row there.
      const invitedRows = await pool.query(
        // Round 23: asId per element, not Number/isInteger — Number.isInteger
        // is true for 1e20 and for 0, so those reached Postgres as an
        // out-of-int4-range value (a swallowed error) and an id no user holds.
        `SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'invited' AND user_id = ANY($2::int[])
            AND EXISTS (SELECT 1 FROM users iu WHERE iu.id = flock_members.user_id AND ${INVITE_RELAY_OPEN_SQL})`,
        [flockId, invitedUserIds.map(asId).filter((n) => n !== null), user.id]
      );
      // The plan is read LAST, right before the emits, so the answer is as
      // fresh as it can be. A plan that has ended is not relayed as an
      // invite: the card the phone builds from this event shows the plan
      // open, and an invited row left on a cancelled plan is exactly the
      // row this relay would otherwise vouch for.
      const flockResult = await pool.query('SELECT id, name, status FROM flocks WHERE id = $1', [flockId]);
      if (flockResult.rows.length === 0) return;
      const flockName = flockResult.rows[0].name;
      const st = flockResult.rows[0].status;
      if (st === 'completed' || st === 'cancelled') return;

      // ONE BLOCK QUESTION FOR BOTH AUDIENCES, ASKED ONCE (latency audit,
      // 2026-09-12). The loop below used to ask isBlockedBetween(user.id,
      // uid) per confirmed invitee - up to 25 serial user_blocks round trips,
      // each one sitting in front of the toast it gates, so the first
      // invitee's card waited on every other invitee's lookup - and then the
      // room echo twenty lines down asked the SET-shaped version of the same
      // question anyway. utils/blocks.js documents exactly this case above
      // getInvisibleUserIds: a block decision for N people is one query and a
      // Set membership test, never isBlockedBetween in a loop. The REST twin
      // (routes/flocks.js POST /:id/invite) has been one set-based read since
      // its own N+1 was batched.
      //
      // TWO DELIBERATE CONSEQUENCES, both in the safe direction.
      //
      //   * getInvisibleUserIds is wider than the pair check by exactly one
      //     thing: a banned account is in the set, because every fan-out that
      //     asks this question treats a ban the way it treats a block (see
      //     the note on that function). So a banned invitee no longer gets
      //     the toast, which changes no delivery: middleware/auth.js refuses
      //     a banned account at the socket handshake and revalidateSession
      //     cuts one that is already connected, so `user:{bannedId}` names no
      //     socket to emit to.
      //   * the fail-closed return now covers the per-invitee toasts as well.
      //     Before, an unreadable block list suppressed only the room echo,
      //     and it did so AFTER every toast had already gone out.
      //
      // Fails closed, because an unreadable block list is not an empty one.
      let inviteInvisible;
      try {
        inviteInvisible = await getInvisibleUserIds(user.id);
      } catch (_) {
        return;
      }
      const inviteHidden = new Set(inviteInvisible);

      for (const row of invitedRows.rows) {
        const uid = row.user_id;
        // Blocked users never see each other's invites
        if (inviteHidden.has(uid)) continue;
        io.to(`user:${uid}`).emit('flock_invite_received', {
          flockId,
          flockName,
          invitedBy: { userId: user.id, name: user.name },
          finished: false,
        });
      }

      // Echo the ids the DATABASE confirmed, never the array off the wire. The
      // raw list was relayed verbatim into every other client's state: 25
      // arbitrary attacker-chosen values (objects, huge strings, ids of people
      // who were never invited) amplified to the whole room.
      //
      // Round 18: and it names the inviter. Its REST twin (routes/flocks.js
      // POST /:id/invite) has fanned this event out per member skipping blocked
      // pairs since the takedown audit — __tests__/takedownLeaks.js pins it —
      // while the socket producer of the SAME event still handed the inviter's
      // name to anyone in the room who had blocked them. Two transports, one
      // event, one guard: same block-excluded broadcast as
      // flock_invite_responded below, delivery scope (room only) unchanged.
      // The block list it filters with is the one read above.
      broadcastExcluding(socket.to(`flock:${flockId}`), inviteInvisible, 'flock_members_invited', {
        flockId,
        invitedBy: { userId: user.id, name: user.name },
        invitedUserIds: invitedRows.rows.map((r) => r.user_id),
      });
    } catch (err) {
      console.error('flock_invite error:', err);
    }
  });

  socket.on('flock_invite_response', async (data) => {
    try {
      if (!allowEvent(socket, 'invite_response', 10, 10_000)) return;
      const { action } = data;
      const flockId = asId(data?.flockId); // round 16 — see vote_venue
      if (flockId === null || !['accepted', 'declined'].includes(action)) return;
      // Round 3: any socket could broadcast fake RSVP activity into a guessed
      // flock id. Round 4: holding a row isn't enough — the persisted status
      // must MATCH the claimed action, so the event only relays what the REST
      // endpoint already recorded.
      const mem = await pool.query(
        'SELECT status FROM flock_members WHERE flock_id = $1 AND user_id = $2',
        [flockId, user.id]
      );
      if (mem.rows.length === 0 || mem.rows[0].status !== action) return;

      const flockResult = await pool.query('SELECT id, name FROM flocks WHERE id = $1', [flockId]);
      if (flockResult.rows.length === 0) return;

      // Round 17: this was the last identity-bearing flock-room broadcast that
      // did not obey blocks. `member_joined`/`member_offline` exclude blocked
      // users, and this event's REST twin (routes/flocks.js flock_invite_responded)
      // already fans out block-filtered — but a member who blocked the responder
      // still saw "<name> accepted" live, by name, over the socket path. Filter
      // the room broadcast the same way the disconnect handler does, keeping the
      // delivery scope (room only) unchanged. Fails closed: no toast beats a
      // leaked one, and REST + chat history still deliver it.
      let invisible;
      try {
        invisible = await getInvisibleUserIds(user.id);
      } catch (_) {
        return;
      }
      broadcastExcluding(io.to(`flock:${flockId}`), invisible, 'flock_invite_responded', {
        flockId,
        userId: user.id,
        userName: user.name,
        action,
      });
    } catch (err) {
      console.error('flock_invite_response error:', err);
    }
  });

  // --- Direct Messages (real-time) ---

  // Join a personal DM room so we can receive DMs
  socket.join(`user:${user.id}`);

  socket.on('send_dm', async (data) => {
    try {
      if (!allowEvent(socket, 'send_dm', 20, 10_000)) {
        socket.emit('error', { message: 'Slow down a moment.' });
        return;
      }
      const { message_type, venue_data, image_url, reply_to_id } = data;
      const text = stripHtml(typeof data.message_text === 'string' ? data.message_text.trim() : '');
      // Echo matching only, and only on the sender's copy; see readClientId.
      const clientId = readClientId(data.client_id);

      // Round 16: `receiverId` went to the database, to `isBlockedBetween`, to
      // `user:${receiverId}` and to the push helper exactly as it arrived off
      // the wire. Two concrete problems, both closed by normalizing once:
      //
      //   - a NON-INTEGER id ("5 ", "5abc", an object) either threw inside a
      //     query or — worse for "5 " — inserted fine (Postgres trims when
      //     casting to int) while `user: 5 ` matched no room, so the DM was
      //     stored and never delivered to anyone but the sender;
      //   - the id was never compared with the sender's own. POST /api/dm/:userId
      //     refuses a self-DM with a 400; the socket path happily persisted one
      //     and echoed it into the sender's other tabs.
      //
      // ROUND 18 — WHO MAY DM WHOM. What used to stand here was a reasoned
      // decision NOT to require a relationship, argued from the REST route:
      // "POST /api/dm/:userId admits ANY existing user, gated only by a mutual
      // block, so matching REST means closing the id-normalization divergences,
      // not narrowing DMs."
      //
      // That premise is now false. routes/messages.js POST /dm/:userId requires
      // hasDmRelationship and answers 403 NOT_CONNECTED_MESSAGE otherwise — it
      // was a directory walk otherwise, dropping a message into a stranger's
      // inbox for every id that resolved, and answering 404 for the ids that
      // did not. Closing it there and not here does not close it: the socket is
      // the transport the app actually sends on, and REST is its offline
      // fallback. So the hole simply moved to the primary path, on an app whose
      // users are 15-22.
      //
      // Both files also asserted, in prose, that this handler already had the
      // gate — utils/relationships.js opens with "sockets/handlers.js already
      // refuses to persist a DM ... between two accounts with no relationship".
      // Now it does.
      //
      // Checked BEFORE moderateImage: a Vision call is billed per image, and a
      // stranger who cannot deliver the message must not be able to spend money
      // finding that out. The receiver-exists lookup further down stays, but it
      // is no longer the only thing standing between an id and an inbox — and
      // note the ONE refusal deliberately covers both "no such user" and "not
      // connected", so neither can be read off the other.
      const receiverId = asId(data?.receiverId);
      if (receiverId === null || receiverId === user.id) return;

      // Same "text or an image" rule as the flock path above, for the same
      // reasons — and these two refusals now SAY something. They used to be
      // bare `return`s, so the message vanished server-side while the client sat
      // on a pending bubble that declared itself failed eight seconds later with
      // no reason attached. The REST twin answers 400 with a worded error for
      // both conditions; the silence was the divergence, not the rejection. (The
      // refusals above this line stay silent on purpose: whether an id exists,
      // and whether you are connected to it, must not be readable off the
      // response.)
      const dmImageCheck = checkInboundImage(image_url);
      if (!text && !dmImageCheck) {
        socket.emit('error', { message: EMPTY_MESSAGE });
        return;
      }
      if (text.length > 5000) {
        socket.emit('error', { message: MESSAGE_TOO_LONG_MESSAGE });
        return;
      }

      // Mutual block — no DMs in either direction.
      if (await isBlockedBetween(user.id, receiverId)) {
        socket.emit('error', { message: 'You can no longer message this user.' });
        return;
      }
      // An accepted friendship, or a conversation that already exists.
      if (!(await hasDmRelationship(user.id, receiverId))) {
        // With the send's own id, so the app knows WHICH message to put on a
        // friend request instead (POST /api/friends/request).
        socket.emit('error', { message: NOT_CONNECTED_MESSAGE, ...(clientId ? { client_id: clientId } : {}) });
        return;
      }
      // UGC text filter (Apple 1.2).
      if (!moderateChatText(text).allowed) {
        socket.emit('error', { message: TEXT_REJECTED_MESSAGE });
        return;
      }

      const allowedTypes = ['text', 'venue_card', 'image'];
      const safeType = allowedTypes.includes(message_type) ? message_type : 'text';

      // ALREADY STORED? As send_message asks (earlierSend): after the block
      // and relationship checks, so a closed thread still answers as closed,
      // and before the screen below, which is billed.
      const earlier = await earlierSend('dm', user.id, clientId, receiverId);
      if (earlier && earlier.row) {
        socket.emit('new_dm', earlierCopy(earlier.row, user.name, clientId));
        return;
      }
      const storedClientId = earlier ? null : clientId;

      // Image safety (round 3): socket sends bypassed the moderation endpoint
      // entirely. Only data-URL images are accepted (no arbitrary remote URLs
      // that could track recipients), and every image is screened fail-closed
      // before it is stored or delivered.
      if (dmImageCheck) {
        if (!dmImageCheck.ok) {
          socket.emit('error', { message: dmImageCheck.message });
          return;
        }
        // Round 16: an image send was charged the same single token as a
        // one-word text message, and an image is not the same thing. Each one
        // costs a PAID Google Vision call (utils/moderation.js), a row holding
        // up to CHAT_IMAGE_MAX_BYTES, and that payload again for the recipient.
        // The socket path allowed 2 per second of a far larger payload with no
        // separate ceiling at all. Its own bucket, so photos are metered as
        // photos and normal chat is unaffected.
        //
        // WHAT THE REST TWIN ACTUALLY HAS — same correction as the flock-chat
        // send above, restated because this call site is read on its own. The
        // old text here claimed "the body limit in server.js and 300 requests
        // per 15 minutes"; apiLimiter is 3000 per 15 minutes (200 a minute, per
        // ADDRESS), and POST /api/dm/:userId is now metered per image by
        // imageSpendLimiter in server.js, keyed on the verified ACCOUNT and
        // sized off the literals below. Keep the two call sites identical:
        // __tests__/imageSpendLimits.test.js asserts they meter the same way.
        if (!allowEvent(socket, 'send_image', 10, 60_000)) {
          socket.emit('error', { message: 'Slow down a moment.' });
          return;
        }
        const verdict = await moderateImage(image_url, { userId: user.id });
        if (!verdict.allowed) {
          socket.emit('error', { message: imageRejectionMessage(verdict) });
          return;
        }
      }

      // Verify receiver exists
      // A banned account is gone from the app; a thread to it is closed the
      // way a blocked one is (UGC-loop audit, 2026-09-05).
      const receiver = await pool.query('SELECT id, name FROM users WHERE id = $1 AND is_banned IS NOT TRUE', [receiverId]);
      if (receiver.rows.length === 0) return;

      // SECURITY: a reply may only reference a message from THIS conversation.
      // Without this check, any authenticated user could DM themselves an
      // arbitrary message ID and read someone else's private message text.
      // Round 16: normalized like every other id on this handler. The REST
      // twin runs `body('reply_to_id').optional().isInt()`; here a non-numeric
      // value threw inside the query and dropped the whole message with no
      // explanation to the sender. The tombstone twin rides with is_hidden
      // here exactly as it does on the REST route: this SELECT returns
      // message_text and the row is fanned out verbatim, so a reply to an
      // unsent message would re-broadcast the words unsend just removed.
      const replyToId = reply_to_id === undefined || reply_to_id === null ? null : asId(reply_to_id);
      let replyRow = null;
      if (reply_to_id !== undefined && reply_to_id !== null && replyToId === null) return;
      if (replyToId) {
        // sender_id, the quoted author's, rides on the quote as it does on the
        // REST twin and the history read (routes/messages.js says why).
        const replyResult = await pool.query(
          `SELECT dm.id, dm.message_text, dm.sender_id, u.name AS sender_name
           FROM direct_messages dm JOIN users u ON u.id = dm.sender_id
           WHERE dm.id = $1
             AND COALESCE(dm.is_hidden, false) = false
             AND dm.sender_deleted_at IS NULL
             AND ((dm.sender_id = $2 AND dm.receiver_id = $3) OR (dm.sender_id = $3 AND dm.receiver_id = $2))`,
          [replyToId, user.id, receiverId]
        );
        replyRow = replyResult.rows[0] || null;
        if (!replyRow) {
          // Foreign, hidden, or nonexistent reply target. REST answers 400
          // here; the socket used to drop the message with nothing said.
          socket.emit('error', { message: 'That message is no longer there to reply to.' });
          return;
        }
      }

      // Same venue-card sanitizing as the flock send path (round 8).
      const dmVenueCheck = sanitizeVenueData(venue_data);
      if (!dmVenueCheck.ok) {
        socket.emit('error', { message: VENUE_REJECTED_MESSAGE });
        return;
      }

      // The thumbnail, under the same rule as every other door: moderated
      // like its image, dropped on any failure, never fatal.
      let dmSafeThumb = null;
      if (dmImageCheck) {
        const rawThumb = readImageThumb(data && data.thumb_url);
        if (rawThumb) {
          try {
            const thumbVerdict = await moderateImage(rawThumb, { userId: user.id });
            if (thumbVerdict.allowed) dmSafeThumb = sanitizeStoredImage(rawThumb);
          } catch { /* no thumbnail */ }
        }
      }

      // THE PAIR IS ASKED AGAIN AFTER THE SCREEN. The block and relationship
      // checks above ran before moderateImage, which can take seconds, and a
      // recipient who blocked the sender in that time, or a ban on either
      // account, used to change nothing: the row was stored and new_dm went to
      // the person who had just blocked them. A ban disconnects the banned
      // account's sockets, but a handler already running carries on. Only an
      // image send waits long enough for this to matter, so only it asks;
      // POST /api/dm/:userId asks the same question at the same point.
      if (dmImageCheck && await isBlockedOrBannedBetween(user.id, receiverId)) {
        socket.emit('error', { message: 'You can no longer message this user.' });
        return;
      }

      // Persist to database
      const result = await pool.query(
        `INSERT INTO direct_messages (sender_id, receiver_id, message_text, message_type, venue_data, image_url, reply_to_id, thumb_url, client_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (sender_id, client_id) WHERE client_id IS NOT NULL DO NOTHING
         RETURNING *`,
        [user.id, receiverId, text, safeType, dmVenueCheck.data ? JSON.stringify(dmVenueCheck.data) : null,
          // Same re-typing as send_message: the stored MIME is the sniffed one.
          dmImageCheck ? sanitizeStoredImage(image_url) : null,
          replyRow ? replyToId : null,
          dmSafeThumb,
          storedClientId]
      );
      // Nothing written: the same send twice at once, as in send_message.
      if (result.rows.length === 0) {
        const twin = await earlierSend('dm', user.id, clientId, receiverId);
        if (twin && twin.row) socket.emit('new_dm', earlierCopy(twin.row, user.name, clientId));
        else socket.emit('error', { message: 'Failed to send message' });
        return;
      }

      // This row IS the relationship (hasDmRelationship counts an existing DM),
      // so the cached "not connected" from a moment ago is now wrong. Without
      // this, the typing dots and live location on a brand new conversation sat
      // out the rest of the 30s TTL after the first message landed.
      invalidateDmRelationshipCache(user.id, receiverId);

      // The thumbnail, not the photo, on both copies below (toLiveImageShape).
      const msg = toLiveImageShape(result.rows[0]);
      msg.sender_name = user.name;
      // Same oversized-avatar guard as the flock send path (REVIEW-ROUND5)
      msg.sender_image =
        (user.profile_image_url && user.profile_image_url.length <= 12000)
          ? user.profile_image_url
          : null;
      msg.reactions = [];
      if (replyRow) msg.reply_to = replyRow;

      // Send to receiver's personal room
      socket.to(`user:${receiverId}`).emit('new_dm', msg);
      // And to the whole SENDING ACCOUNT, not this socket alone. An account is
      // several devices here (the reaction, vote and pin echoes below say so
      // and go through io for that reason); a socket.emit reached the phone
      // that sent and left the laptop sitting in the same thread showing
      // nothing until it reconnected (guest and DM audit, 2026-09-05). The
      // client dedupes on message id and matches its own optimistic bubble by
      // the client id, which rides on this copy and never on the one above.
      io.to(`user:${user.id}`).emit('new_dm', ownEcho(msg, clientId, { status: 'sent' }));

      // DELIVERY. The emit above went to the recipient's room; if a socket was
      // in it, the bytes reached a device. The dm_delivered receipt lands on
      // the sender's room after their own new_dm echo, which is the order the
      // client needs to have a row to attach it to.
      //
      // Floating with its own catch, like the push below and for the same
      // reason: an unhandled rejection here is a process exit on Node 18+, and
      // a receipt is never worth a message.
      if (deliveredToLiveSocket(io, receiverId)) {
        markDmDelivered(io, receiverId, user.id, msg.id, { blockChecked: true })
          .catch((e) => console.error('DM delivery receipt error:', e.message));
      }

      // Push notification for offline DM recipient
      const preview = (text || '').substring(0, 100);
      pushIfOfflineDebounced(io, receiverId,
        user.name,
        preview,
        { type: 'dm_message', senderId: String(user.id), dmId: String(msg.id) }
      ).catch(() => {});
    } catch (err) {
      console.error('send_dm error:', err);
      // send_message says so; this one swallowed it, and the sender waited out
      // the echo timer with no reason.
      socket.emit('error', { message: 'Failed to send message' });
    }
  });

  // DM reactions (real-time)
  // DM reactions: the counterpart is DERIVED from the message row, never
  // trusted from the client, and mutual blocks apply (audit 2026-08-12).
  // Round 16: `emoji` was taken raw here. Anything longer than VARCHAR(10) was
  // a Postgres error swallowed by the catch — but the same value is echoed
  // straight back out in `dm_reaction_added`, so a non-string (object, array)
  // reached the counterpart's client verbatim before the insert ever failed.
  // normalizeEmoji is the one rule for a reaction, which the REST add routes
  // apply too; see module scope.
  //
  // Round 18 — TAKEDOWN PARITY. POST /api/dm/messages/:id/react looks the
  // message up with `AND COALESCE(is_hidden, false) = false` and answers 404
  // for a moderator-hidden DM; this lookup had no predicate at all, so the same
  // action simply succeeded over the other transport. A client holding the id
  // (every client that saw the message before it was taken down holds it) could
  // keep writing dm_emoji_reactions rows against hidden content and keep
  // pushing `dm_reaction_added` — naming the reactor — at the person the
  // takedown was meant to protect. A guard that only one of two transports has
  // is not a guard.
  //
  // REMOVAL stays ungated on purpose: see dm_remove_react below.
  socket.on('dm_react', async (data) => {
    try {
      if (!allowEvent(socket, 'dm_react', 30, 10_000)) return;
      const dmId = asId(data?.dmId);
      const emoji = normalizeEmoji(data?.emoji);
      if (dmId === null || !emoji) return;

      const dm = await pool.query(
        `SELECT sender_id, receiver_id FROM direct_messages
         WHERE id = $1 AND COALESCE(is_hidden, false) = false
           AND sender_deleted_at IS NULL`,
        [dmId]
      );
      if (dm.rows.length === 0) return;
      if (dm.rows[0].sender_id !== user.id && dm.rows[0].receiver_id !== user.id) return;
      const counterpart = dm.rows[0].sender_id === user.id ? dm.rows[0].receiver_id : dm.rows[0].sender_id;
      if (await isBlockedBetween(user.id, counterpart)) return;
      // A BANNED COUNTERPART ENDS THE THREAD HERE TOO. POST
      // /api/dm/messages/:id/react refuses one, and this twin asked only about
      // blocks, so the same reaction still landed in a banned account's
      // thread over the socket. hasDmRelationship answers no for a banned
      // counterpart (utils/relationships.js) and is what every other
      // persisting DM handler in this file asks; for a participant of the
      // message it can answer no for nothing else, since the message row is
      // itself the DM that makes the pair related. Uncached, like send_dm's:
      // this writes a row.
      if (!(await hasDmRelationship(user.id, counterpart))) return;

      await pool.query(
        `INSERT INTO dm_emoji_reactions (dm_id, user_id, emoji) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [dmId, user.id, emoji]
      );

      // The echo goes to the ACCOUNT's room, not back down this one socket.
      //
      // An account is explicitly several devices here: MAX_SOCKETS_PER_USER is
      // 8 and device tokens are stored per device, so the laptop with the web
      // app open and the phone in the hand are both live sockets sitting in
      // `user:{id}`. `socket.emit` reaches exactly one of them, the one that
      // sent the event, so a reaction tapped on the phone left the laptop
      // showing the old count until something made it re-read the thread.
      // POST /api/dm/messages/:id/react — the same action, the fallback the
      // client uses when its socket is DOWN — has always echoed with
      // `io.to(user:${req.user.id})` and reached every device, so the tap
      // worked properly only on the worse connection. `user:{id}` contains
      // this socket too, so the device that acted still gets its own copy.
      const payload = { dmId, emoji, userId: user.id, userName: user.name };
      socket.to(`user:${counterpart}`).emit('dm_reaction_added', payload);
      io.to(`user:${user.id}`).emit('dm_reaction_added', payload);
    } catch (err) {
      console.error('dm_react error:', err);
    }
  });

  // Deliberately NOT filtered on is_hidden, and the DELETE twin in
  // routes/messages.js is not either — cleaning up after a takedown is not
  // interaction with the content. Someone who reacted before a message was
  // hidden must still be able to take that reaction back; refusing here would
  // freeze their name onto content a moderator has removed. The row this
  // touches is the caller's OWN reaction (dm_id + user_id + emoji), it reads no
  // message text, and the event it emits carries no content.
  //
  // Sweep of every other row lookup on this file for the same missing
  // predicate (round 18, prompted by the dm_react gap above):
  //   - send_dm's reply-target lookup already filters
  //     `COALESCE(dm.is_hidden, false) = false`, so a hidden DM cannot be
  //     quoted back into the thread over the socket either;
  //   - the vote tally in vote_venue reads `guest_rsvps`, and it filters
  //     `COALESCE(gr.is_hidden, false) = false` — a guest whose RSVP a
  //     moderator removed must not still be moving the venue vote (and
  //     broadcastGuestRsvp receives an already-filtered payload from
  //     routes/guest.js, so it reads nothing itself);
  //   - nothing else here reads a moderatable row. The remaining lookups are
  //     users, flocks, flock_members, friendships, user_blocks, venue_votes,
  //     guest_votes, dm_venue_votes and venue_profiles — none of which carry
  //     is_hidden. `messages`, `stories`, `venue_reviews` and
  //     `venue_promotions` do, and no socket handler reads any of them.
  socket.on('dm_remove_react', async (data) => {
    try {
      if (!allowEvent(socket, 'dm_react', 30, 10_000)) return;
      const dmId = asId(data?.dmId);
      const emoji = normalizeEmoji(data?.emoji);
      if (dmId === null || !emoji) return;

      const dm = await pool.query('SELECT sender_id, receiver_id FROM direct_messages WHERE id = $1', [dmId]);
      if (dm.rows.length === 0) return;
      if (dm.rows[0].sender_id !== user.id && dm.rows[0].receiver_id !== user.id) return;
      const counterpart = dm.rows[0].sender_id === user.id ? dm.rows[0].receiver_id : dm.rows[0].sender_id;
      // Blocks end all interaction, removals included (same as dm_react).
      if (await isBlockedBetween(user.id, counterpart)) return;

      // RETURNING, because a removal that removed nothing is not news: this
      // used to announce every attempt, so a participant could push an event
      // naming themselves into the other person's open socket as often as the
      // dm_react budget allowed, whether or not there was a reaction to take
      // back. The REST twin has answered 404 and said nothing since it was
      // written.
      const removed = await pool.query(
        'DELETE FROM dm_emoji_reactions WHERE dm_id = $1 AND user_id = $2 AND emoji = $3 RETURNING dm_id',
        [dmId, user.id, emoji]
      );
      if (removed.rows.length === 0) return;

      const payload = { dmId, emoji, userId: user.id };
      // The removal is cleanup and stays allowed; the event is contact, and a
      // banned counterpart gets none (the REST twin's rule). hasDmRelationship
      // is the question every other DM contact here asks, and for the two
      // people a message sits between it answers no for a ban and nothing
      // else. Uncached, like dm_react's: a stale "yes" would outlive the ban.
      let counterpartHears = false;
      try {
        counterpartHears = await hasDmRelationship(user.id, counterpart);
      } catch (audienceErr) {
        console.error('dm_remove_react audience check failed:', audienceErr.message);
      }
      if (counterpartHears) socket.to(`user:${counterpart}`).emit('dm_reaction_removed', payload);
      // The account room rather than this socket, for the reason written out
      // over dm_react above. DELETE /api/dm/messages/:id/react/:emoji is the
      // twin, and it already echoes to `user:${req.user.id}`.
      io.to(`user:${user.id}`).emit('dm_reaction_removed', payload);
    } catch (err) {
      console.error('dm_remove_react error:', err);
    }
  });

  // DM venue voting (real-time)
  socket.on('dm_vote_venue', async (data) => {
    try {
      if (!allowEvent(socket, 'dm_vote_venue', 30, 10_000)) return;
      const receiverId = asId(data?.receiverId);
      // Round 16: this was `parseInt(data.receiverId, 10)`, so "7abc" became 7.
      // Round 16: venue_name and venue_id went to the database and out to the
      // counterpart with no length clamp and no UGC screen, while the flock
      // twin (vote_venue, above) and dm_pin_venue both clamp AND screen. Both
      // columns are VARCHAR(255): an over-long name was a swallowed Postgres
      // error rather than a rejection, and a slur was simply accepted, which is
      // the exact Apple 1.2 gap the other two handlers were fixed for.
      const venue_name = stripHtml(typeof data?.venue_name === 'string' ? data.venue_name.trim() : '').slice(0, 255);
      const venue_id = typeof data?.venue_id === 'string' ? data.venue_id.slice(0, 255) : null;
      if (receiverId === null || receiverId === user.id || !venue_name) return;
      // Google's text is screened as Google's text; see moderateVenueText.
      if (!moderateVenueText(venue_name, venue_id).allowed) {
        socket.emit('error', { message: VENUE_TEXT_REJECTED_MESSAGE });
        return;
      }
      if (await isBlockedBetween(user.id, receiverId)) return;
      // Round 13: this wrote dm_venue_votes rows into any pair the caller named.
      if (!(await hasDmRelationship(user.id, receiverId))) return;

      const u1 = Math.min(user.id, receiverId);
      const u2 = Math.max(user.id, receiverId);

      // Round 16: read-then-write across three separate pool checkouts, so the
      // toggle raced exactly the way the flock vote did before round 11 — two
      // taps in flight could both see "no existing vote", both DELETE, and both
      // INSERT. UNIQUE is (pair, user, venue_name), so two DIFFERENT venue names
      // survive and one person holds two votes in a two-person conversation.
      // Same fix as vote_venue: one transaction, serialized on the pair+voter
      // with an advisory lock.
      const dmVoteClient = await pool.connect();
      try {
        await dmVoteClient.query('BEGIN');
        await dmVoteClient.query(
          "SELECT pg_advisory_xact_lock(hashtext('dmvote:' || $1::text || ':' || $2::text || ':' || $3::text))",
          [String(u1), String(u2), String(user.id)]
        );
        const existing = await dmVoteClient.query(
          `SELECT id FROM dm_venue_votes WHERE user1_id = $1 AND user2_id = $2 AND user_id = $3 AND venue_name = $4`,
          [u1, u2, user.id, venue_name]
        );
        // Either way the voter ends up with AT MOST one row in this pair: the
        // unconditional delete makes the toggle-off and the switch the same
        // statement, so no path can leave two behind.
        await dmVoteClient.query(
          `DELETE FROM dm_venue_votes WHERE user1_id = $1 AND user2_id = $2 AND user_id = $3`,
          [u1, u2, user.id]
        );
        if (existing.rows.length === 0) {
          await dmVoteClient.query(
            `INSERT INTO dm_venue_votes (user1_id, user2_id, user_id, venue_name, venue_id) VALUES ($1, $2, $3, $4, $5)`,
            [u1, u2, user.id, venue_name, venue_id]
          );
        }
        await dmVoteClient.query('COMMIT');
      } catch (txErr) {
        await dmVoteClient.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        dmVoteClient.release();
      }

      const votes = await pool.query(DM_VOTE_TALLY_SQL, [u1, u2]);

      // `withUserId` names the OTHER side of the conversation this tally
      // belongs to, and it is therefore different for each recipient. Without
      // it the event was unattributable: App.js keeps one vote list for
      // whichever DM is open, and `voter` is the sender in the copy that goes
      // out and the recipient themselves in the echo, so neither client could
      // tell whether an arriving tally was for the thread on screen. A vote in
      // any other conversation overwrote the list the user was looking at.
      //
      // The two copies differ in their votes too, since 2026-11-03: each of
      // the two is sent their own view of each option's deal (dmVotesFor
      // above), so a drink deal the voter may see never rides the copy that
      // goes to a person we do not know is 21, and the other way round.
      const votesOf = await dmVotesFor(votes.rows, [receiverId, user.id]);
      const tally = { voter: { userId: user.id, name: user.name }, venue_name };
      socket.to(`user:${receiverId}`).emit('dm_new_vote', { ...tally, votes: votesOf(receiverId), withUserId: user.id });
      // The account room rather than this socket, for the reason written out
      // over dm_react above. Only the delivery changes: the two payloads stay
      // different, because each side has to be told who the OTHER side is, and
      // the voter's copy still names the receiver. There is no emit at all on
      // POST /api/dm/:userId/venue-votes; that route answers with the fresh
      // tally in its body, so over REST the acting device is served by the
      // response and there is nothing to echo. Over the socket there is no
      // response, which makes this the only thing the voter's other devices
      // ever hear.
      io.to(`user:${user.id}`).emit('dm_new_vote', { ...tally, votes: votesOf(user.id), withUserId: receiverId });
    } catch (err) {
      console.error('dm_vote_venue error:', err);
    }
  });

  // DM pin venue (real-time sync)
  socket.on('dm_pin_venue', async (data) => {
    try {
      if (!allowEvent(socket, 'dm_pin_venue', 20, 10_000)) return;
      const { venue_name, venue_address, venue_id, venue_rating, venue_photo_url } = data;
      const receiverId = asId(data?.receiverId); // round 16: was parseInt, so "7abc" resolved to 7
      if (receiverId === null || receiverId === user.id || !venue_name) return;
      if (await isBlockedBetween(user.id, receiverId)) return;
      // Round 13: dm_pinned_venues upserts on the (user1, user2) pair, so
      // without this a stranger could overwrite two other people's pinned venue.
      if (!(await hasDmRelationship(user.id, receiverId))) return;
      const u1 = Math.min(user.id, receiverId);
      const u2 = Math.max(user.id, receiverId);
      const safeName = stripHtml(typeof venue_name === 'string' ? venue_name.trim() : '').slice(0, 255);
      const safeVenueId = typeof venue_id === 'string' ? venue_id.slice(0, 256) : null;
      // Round 8: same screen + photo-proxy-only rule as venue cards. Google's
      // text is screened as Google's text; see moderateVenueText.
      if (!moderateVenueText(safeName, safeVenueId).allowed) return;
      const safeAddress = typeof venue_address === 'string' ? stripHtml(venue_address.trim()).slice(0, 512) : null;
      if (safeAddress && !moderateVenueText(safeAddress, safeVenueId).allowed) return;
      // venue_rating is NUMERIC(2,1): 9.9 is the column's ceiling and Google's
      // scale ends at 5. Anything else used to reach Postgres and come back a
      // silent failure here (a swallowed 500 on the REST twin). Bounded like
      // every other field on this event.
      const safeRating = Number.isFinite(venue_rating) && venue_rating >= 0 && venue_rating <= 5 ? venue_rating : null;
      const safePhoto = safeVenuePhotoUrl(venue_photo_url);

      await pool.query(
        `INSERT INTO dm_pinned_venues (user1_id, user2_id, venue_name, venue_address, venue_id, venue_rating, venue_photo_url, pinned_by, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
         ON CONFLICT (user1_id, user2_id) DO UPDATE SET
           venue_name = EXCLUDED.venue_name, venue_address = EXCLUDED.venue_address, venue_id = EXCLUDED.venue_id,
           venue_rating = EXCLUDED.venue_rating, venue_photo_url = EXCLUDED.venue_photo_url,
           pinned_by = EXCLUDED.pinned_by, updated_at = NOW()`,
        [u1, u2, safeName, safeAddress, safeVenueId, safeRating, safePhoto, user.id]
      );

      // Same per-recipient `withUserId` as dm_new_vote above, for the same
      // reason: `pinned_by` is the sender in both copies, so the echo the
      // sender gets back names themselves and identifies no conversation. The
      // pin is one slot in App.js keyed on the open thread, and this row
      // upserts on the PAIR, so an unattributable event meant a pin set in one
      // conversation redrew the card in whichever one happened to be open.
      const pin = { venue_name: safeName, venue_address: safeAddress, venue_id: safeVenueId, venue_rating: safeRating, venue_photo_url: safePhoto, pinned_by: user.id, pinned_by_name: user.name };
      socket.to(`user:${receiverId}`).emit('dm_venue_pinned', { ...pin, withUserId: user.id });
      // The account room rather than this socket, for the reason written out
      // over dm_react above, and the two payloads stay different for the reason
      // written out just here. PUT /api/dm/:userId/pinned-venue already echoes
      // to `user:${req.user.id}`, so a pin set from a phone redrew the card on
      // a laptop only when the phone had fallen back to HTTP.
      io.to(`user:${user.id}`).emit('dm_venue_pinned', { ...pin, withUserId: receiverId });
    } catch (err) {
      console.error('dm_pin_venue error:', err);
    }
  });

  // DM location sharing
  // Mutual-block enforcement on ephemeral DM events (audit 2026-08-12): these
  // previously trusted any receiverId, letting a blocked user ping typing/
  // location events into their blocker's client. Cached check keeps the
  // per-keystroke cost off the database.
  //
  // ROUND 24 — "NOT BLOCKED" WAS NEVER THE WHOLE GATE ON THESE FOUR.
  // Round 13 recorded a deliberate split: persisting DM handlers require a
  // relationship, "ephemeral handlers — typing, location — keep the cheaper
  // block-only check". That split was defensible while send_dm admitted any
  // existing user, because these four could then reach nobody a message could
  // not already reach. Round 18 closed send_dm (and the REST twin) behind
  // hasDmRelationship and did not come back for them, so the four handlers
  // below became the only way left to put yourself into a stranger's client:
  //
  //   * dm_share_location hands an arbitrary account your NAME and your live
  //     coordinates, and App.js writes them straight into the pin it draws for
  //     the person the user is actually talking to;
  //   * dm_stop_sharing_location clears that pin, so a stranger can also blank
  //     out the location of the friend the victim is genuinely tracking;
  //   * dm_typing puts a stranger's name behind "is typing" in an open thread.
  //
  // None of it is persisted, which is exactly why the write budgets never
  // covered it. The relationship check is the same one send_dm runs, through a
  // 30s pair cache (utils/relationships.js) so a per-keystroke event still does
  // not mean a per-keystroke query — the same trade isBlockedBetweenCached
  // already makes for the control right next to it. Block first, relationship
  // second: both are cached, and the block answer is the one that must not be
  // reachable around.
  // Round 16: all four of these took `receiverId` raw. Two consequences, and
  // the id is normalized here for both:
  //   - the value became part of isBlockedBetweenCached's cache key, so junk
  //     ids churned a fixed-size cache that real block decisions live in
  //     (utils/blocks.js clears the whole map at 5000 entries), costing extra
  //     database lookups for everybody else;
  //   - anything that was not exactly the id's canonical spelling produced a
  //     `user:{junk}` room name that matched nobody, so the event was silently
  //     lost rather than refused.
  // WHO IS CURRENTLY BEING SHOWN THIS SOCKET'S LOCATION IN A DM.
  //
  // The flock share has a disconnect path; the DM share had none. It is
  // symmetric only while both sides stay connected, and the far more likely end
  // of a DM share is that the sharer's connection simply goes - services/
  // socket.js tears the socket down the instant the app is backgrounded on
  // native. Their emit loop stops, no stop is ever sent, and the recipient's
  // dmMemberLocation is only cleared by dm_member_stopped_sharing or by
  // switching threads. The banner kept saying the other person was sharing,
  // indefinitely. Their React state does not survive a relaunch either, so they
  // never resume and never send the stop themselves.
  //
  // Per socket, so a second device sharing to the same peer is tracked on its
  // own connection and a socket can only withdraw what it added. Whether the
  // peer is TOLD the share ended is decided by dmShareCounts above the
  // handlers, which knows how many of this account's sockets are still
  // sharing with them.
  const dmSharingWith = new Set();

  socket.on('dm_share_location', async (data) => {
    if (!allowEvent(socket, 'dm_location', 30, 10_000)) return;
    const receiverId = asId(data?.receiverId);
    const { lat, lng } = data || {};
    if (receiverId === null || !isLatLng(lat, lng)) return;
    // Where this share stood when the position arrived; see the stop below.
    const endMark = dmShareEndMark(user.id, receiverId);
    if (await isBlockedBetweenCached(user.id, receiverId)) return;
    if (!(await hasDmRelationshipCached(user.id, receiverId))) return;
    // THE SOCKET MAY HAVE GONE WHILE THOSE TWO WERE AWAITED (adversarial
    // audit round 2, 2026-09-05). The disconnect handler withdraws whatever
    // dmSharingWith holds and clears it; if it ran during the awaits it found
    // nothing, and this handler then resumed on a dead socket, added the peer
    // and moved dmShareCounts up with no disconnect left to move it down. The
    // account's next socket could stop sharing and the count would still say
    // live, so the peer never got the stop and kept a pin on their map. A
    // dead socket registers nothing.
    if (socket.disconnected) return;
    // AND A STOP MAY HAVE GONE OUT WHILE THEY WERE AWAITED. Both reads go to
    // the database on a cache miss, so a stop sent after this position could
    // finish its own reads first, withdraw the share and tell the peer, and
    // this position then resumed, registered the share again and put the pin
    // back on a map that had just cleared it, with the sharer's app sending
    // nothing more that would take it off. The flock tick's race and the
    // flock tick's answer (markShareEnded): the stop marks the pair, and a
    // position that sees the mark move while it read is not sent.
    if (dmShareEndMark(user.id, receiverId) !== endMark) return;
    // Every position tick arrives as this event; the count moves on the first.
    if (!dmSharingWith.has(receiverId)) {
      dmSharingWith.add(receiverId);
      dmShareBegan(user.id, receiverId);
    }
    socket.to(`user:${receiverId}`).emit('dm_location_update', {
      userId: user.id, name: user.name, lat, lng, timestamp: Date.now(),
    });
  });

  socket.on('dm_stop_sharing_location', async (data) => {
    if (!allowEvent(socket, 'dm_location', 30, 10_000)) return;
    const receiverId = asId(data?.receiverId);
    if (receiverId === null) return;
    if (await isBlockedBetweenCached(user.id, receiverId)) return;
    if (!(await hasDmRelationshipCached(user.id, receiverId))) return;
    // Marked before the share is withdrawn and the stop goes out, and in the
    // same synchronous run as both, so a position of this pair still reading
    // is dropped (dm_share_location). After the two checks, so a mark only
    // ever names a pair that passed them.
    markDmShareEnded(user.id, receiverId);
    // Withdraw only what this socket added, and stay quiet while another
    // socket of this account is still feeding the pin. A stop from a socket
    // that never shared (the client reconnected and tapped stop before its
    // next tick) still goes out when nothing is live, as it always did.
    if (dmSharingWith.delete(receiverId)) dmShareEnded(user.id, receiverId);
    if (dmShareLive(user.id, receiverId)) return;
    socket.to(`user:${receiverId}`).emit('dm_member_stopped_sharing', { userId: user.id });
  });

  // DM typing indicators
  socket.on('dm_typing', async (data) => {
    if (!allowEvent(socket, 'dm_typing', 60, 10_000)) return;
    const receiverId = asId(data?.receiverId);
    if (receiverId === null) return;
    if (await isBlockedBetweenCached(user.id, receiverId)) return;
    if (!(await hasDmRelationshipCached(user.id, receiverId))) return;
    // Same race and same answer as the flock twin: see typingInFlocks.
    if (socket.disconnected) return;
    typingToPeers.add(receiverId);
    socket.to(`user:${receiverId}`).emit('dm_user_typing', {
      userId: user.id,
      name: user.name,
    });
  });

  socket.on('dm_stop_typing', async (data) => {
    if (!allowEvent(socket, 'dm_typing', 60, 10_000)) return;
    const receiverId = asId(data?.receiverId);
    if (receiverId === null) return;
    typingToPeers.delete(receiverId);
    if (await isBlockedBetweenCached(user.id, receiverId)) return;
    if (!(await hasDmRelationshipCached(user.id, receiverId))) return;
    socket.to(`user:${receiverId}`).emit('dm_user_stopped_typing', {
      userId: user.id,
    });
  });

  // --- Read receipts (migration 065) -------------------------------------
  //
  // FOUR EVENTS IN, TWO OUT PER SURFACE, AND ONE HARD LINE BETWEEN THEM.
  //
  //   dm_ack / flock_ack   the client received these. DELIVERED.
  //   dm_open / flock_open the client has this thread on screen. OPENED.
  //
  // The `_ack` pair exists so a live client can confirm what it actually took
  // off the wire, and the send paths above already mark delivery for a
  // recipient whose socket was in the room when the message went out — so a
  // client that never acks still gets an honest Delivered, and one that does
  // ack closes the gap for a message that arrived while the socket was mid
  // reconnect.
  //
  // The `_open` pair is the only thing in the entire backend that may set an
  // open receipt. Not a history fetch, not a push tap, not the unread cursor
  // from migration 056, and not presence: a socket in `user:{id}` proves a
  // connection, and the whole of services/pushHelper.js's presence comment is
  // about why that is not a person looking. Only a client saying, of itself,
  // "this thread is on screen" can make this claim, because it is the only
  // party that knows.
  //
  // ONE RATE BUCKET FOR ALL FOUR. The client batches these (a receipt has no
  // value at keystroke resolution), and they are writes on the two hottest
  // tables in the chat, so they are metered as one stream rather than four
  // independent allowances that add up to four times the number written here.
  //
  // Everything below fans out through the markers at module scope, which is
  // where the block rules live: a DM receipt refuses a blocked pair outright,
  // and a flock receipt is announced through emitToFlockExcludingBlocked keyed
  // on the READER, so a person who blocked the reader is never told they read
  // anything.
  const RECEIPT_LIMIT = 30;
  const RECEIPT_WINDOW_MS = 10_000;

  socket.on('dm_ack', async (data) => {
    if (!allowEvent(socket, 'receipt', RECEIPT_LIMIT, RECEIPT_WINDOW_MS)) return;
    const withUserId = asId(data?.withUserId);
    if (withUserId === null) return;
    // `upToId` is optional and absent means "everything from this person",
    // which is what a catch-up ack means. asId refuses anything it cannot
    // read, so a junk value bounds the sweep to nothing rather than widening
    // it to everything.
    const upToId = data?.upToId == null ? null : asId(data.upToId);
    if (data?.upToId != null && upToId === null) return;
    await markDmDelivered(io, user.id, withUserId, upToId);
  });

  socket.on('dm_open', async (data) => {
    if (!allowEvent(socket, 'receipt', RECEIPT_LIMIT, RECEIPT_WINDOW_MS)) return;
    const withUserId = asId(data?.withUserId);
    if (withUserId === null) return;
    const upToId = data?.upToId == null ? null : asId(data.upToId);
    if (data?.upToId != null && upToId === null) return;
    await markDmOpened(io, user.id, withUserId, upToId);
  });

  socket.on('flock_ack', async (data) => {
    if (!allowEvent(socket, 'receipt', RECEIPT_LIMIT, RECEIPT_WINDOW_MS)) return;
    const flockId = asId(data?.flockId);
    const upToId = asId(data?.upToId);
    // A flock watermark has no "everything" form: it is an id, so an absent or
    // unreadable one is nothing to record rather than a sweep of the thread.
    if (flockId === null || upToId === null) return;
    await markFlockDelivered(io, flockId, user.id, user.name, upToId);
  });

  socket.on('flock_open', async (data) => {
    if (!allowEvent(socket, 'receipt', RECEIPT_LIMIT, RECEIPT_WINDOW_MS)) return;
    const flockId = asId(data?.flockId);
    const upToId = asId(data?.upToId);
    if (flockId === null || upToId === null) return;
    await markFlockOpened(io, flockId, user.id, user.name, upToId);
  });

  // --- Venue confirmed by creator ---

  socket.on('select_venue', async (data) => {
    try {
      if (!allowEvent(socket, 'select_venue', 10, 10_000)) return;
      const flockId = asId(data?.flockId); // round 16 — see vote_venue
      if (flockId === null) return;
      // Round 9: these went straight from the wire into the flock row and the
      // broadcast. Clamp and screen them like every other venue text field.
      const venue_name = stripHtml(typeof data.venue_name === 'string' ? data.venue_name.trim() : '').slice(0, 255);
      const venue_address = typeof data.venue_address === 'string'
        ? stripHtml(data.venue_address.trim()).slice(0, 512) || null
        : null;
      const venue_id = typeof data.venue_id === 'string'
        ? data.venue_id.trim().slice(0, 255) || null
        : null;

      if (!venue_name) {
        socket.emit('error', { message: 'Venue name is required' });
        return;
      }
      if (venue_id !== null && !isPlaceIdShaped(venue_id)) {
        socket.emit('error', { message: 'Invalid venue id' });
        return;
      }
      if (!moderateText(venue_name).allowed || (venue_address && !moderateText(venue_address).allowed)) {
        socket.emit('error', { message: TEXT_REJECTED_MESSAGE });
        return;
      }

      // Only the flock creator can confirm a venue
      // venue_name rides along with the creator check so the system row below
      // can tell a real change from a re-confirmation. The creator tapping the
      // same venue twice, or a client retrying, would otherwise post "Maya set
      // the venue: Kome" again underneath the identical line.
      const flock = await pool.query('SELECT creator_id, venue_name FROM flocks WHERE id = $1', [flockId]);
      if (flock.rows.length === 0 || flock.rows[0].creator_id !== user.id) {
        socket.emit('error', { message: 'Only the flock creator can select a venue' });
        return;
      }

      // confirmed_at (migration 102) on the move into confirmed only, keeping
      // the first stamp, the rule PUT /api/flocks/:id keeps: re-picking the
      // venue of a plan that is already confirmed is not a new confirmation.
      // A NEW VENUE IS ONE BLOCK, the rule PUT /api/flocks/:id follows. This
      // event carries a name, an address and a place id and nothing else, and
      // it wrote those three over a row that kept the old venue's
      // coordinates, rating and photo: a plan called Joe's Bar with Kome's
      // map pin, weather and distances. So a DIFFERENT venue (by place id when
      // both sides have one, by name otherwise, decided on the row) clears
      // what this cannot send, and the same venue confirmed again keeps what
      // the plan already has and only fills in what this adds. Every SET reads
      // the row as it was before this statement, so the comparison is against
      // the old venue whichever column it sits beside. Each parameter is cast
      // the same way wherever it appears (42P08; sqlParameterTypes prepares
      // this).
      const updated = await pool.query(
        `UPDATE flocks
         SET venue_name = $1::text,
             venue_address = CASE WHEN CASE WHEN $3::text IS NOT NULL AND venue_id IS NOT NULL THEN $3::text <> venue_id ELSE $1::text IS DISTINCT FROM venue_name END
                                  THEN $2::text ELSE COALESCE($2::text, venue_address) END,
             venue_id = CASE WHEN CASE WHEN $3::text IS NOT NULL AND venue_id IS NOT NULL THEN $3::text <> venue_id ELSE $1::text IS DISTINCT FROM venue_name END
                             THEN $3::text ELSE COALESCE($3::text, venue_id) END,
             venue_latitude = CASE WHEN CASE WHEN $3::text IS NOT NULL AND venue_id IS NOT NULL THEN $3::text <> venue_id ELSE $1::text IS DISTINCT FROM venue_name END
                                   THEN NULL ELSE venue_latitude END,
             venue_longitude = CASE WHEN CASE WHEN $3::text IS NOT NULL AND venue_id IS NOT NULL THEN $3::text <> venue_id ELSE $1::text IS DISTINCT FROM venue_name END
                                    THEN NULL ELSE venue_longitude END,
             venue_rating = CASE WHEN CASE WHEN $3::text IS NOT NULL AND venue_id IS NOT NULL THEN $3::text <> venue_id ELSE $1::text IS DISTINCT FROM venue_name END
                                 THEN NULL ELSE venue_rating END,
             venue_photo_url = CASE WHEN CASE WHEN $3::text IS NOT NULL AND venue_id IS NOT NULL THEN $3::text <> venue_id ELSE $1::text IS DISTINCT FROM venue_name END
                                    THEN NULL ELSE venue_photo_url END,
             status = 'confirmed',
             confirmed_at = CASE WHEN status IS DISTINCT FROM 'confirmed' THEN COALESCE(confirmed_at, NOW()) ELSE confirmed_at END,
             updated_at = NOW()
         WHERE id = $4 AND status NOT IN ('completed', 'cancelled')
         RETURNING venue_address, venue_id, venue_latitude, venue_longitude, venue_rating, venue_photo_url`,
        [venue_name, venue_address, venue_id, flockId]
      );
      if (updated.rowCount === 0) {
        socket.emit('error', {
          message: 'This plan is finished and cannot be reopened',
          code: 'FLOCK_CLOSED',
        });
        return;
      }

      // Round 18: `selected_by` carries the creator's name, and this was the
      // last identity-bearing broadcast on the file that reached the room
      // unfiltered. The precedent is settled in both directions — round 17 did
      // this to flock_invite_responded here, and routes/flocks.js already
      // block-filters flock_updated, which is the same thing (a plan state
      // change that names who made it). A member who blocked the flock creator
      // was still told, by name, the moment that creator confirmed the venue.
      // Fails closed; the venue itself still arrives on the next REST read, so
      // what a blocked member loses is the live toast, not the plan.
      let selectInvisible;
      try {
        selectInvisible = await getInvisibleUserIds(user.id);
      } catch (_) {
        return;
      }
      // The venue block as the row now holds it, so every open app points at
      // the venue the plan is at: a move carries the cleared coordinates, and
      // a re-confirm carries the address and place id the row kept rather
      // than the blanks this event may have sent. What the event sent stands
      // in only for a reply that carries no row.
      const stored = updated.rows[0] || {};
      const storedOr = (key, sent) => (Object.prototype.hasOwnProperty.call(stored, key) ? stored[key] : sent);
      broadcastExcluding(io.to(`flock:${flockId}`), selectInvisible, 'venue_selected', {
        flockId,
        venue_name,
        venue_address: storedOr('venue_address', venue_address),
        venue_id: storedOr('venue_id', venue_id),
        venue_latitude: storedOr('venue_latitude', null),
        venue_longitude: storedOr('venue_longitude', null),
        venue_rating: storedOr('venue_rating', null),
        venue_photo_url: storedOr('venue_photo_url', null),
        selected_by: { userId: user.id, name: user.name },
      });

      // AND THE STREAM GETS THE RECORD (migration 067). Everything above this
      // point tells the room the CURRENT state: the flocks row is updated, the
      // header repaints, a toast fires. None of it survives not being looked
      // at. A member whose phone was in their pocket, or who joins tomorrow,
      // sees a confirmed venue and no account of when it was decided or by
      // whom, because a header can only show what is true now.
      //
      // Only on an actual change. Re-confirming the same venue is a no-op and
      // the stream should not narrate it.
      if (flock.rows[0].venue_name !== venue_name) {
        const systemRow = await writeSystemMessage(flockId, user.id, SYSTEM_KINDS.VENUE_SET, venue_name);
        // Null means the write failed and logged. The venue IS confirmed
        // either way, so there is nothing to tell the user and nothing to roll
        // back; the stream simply does not carry the note. Wrapped again
        // because the fan-out reads the roster, and a note about a plan change
        // must never be able to fail the plan change.
        if (systemRow) {
          try {
            systemRow.sender_name = user.name;
            systemRow.reactions = [];
            // Fanned out on the SAME rule as an ordinary message: per member,
            // through the invisible set already computed above, never to the
            // room. A system row names its actor, so somebody who blocked the
            // creator must not be handed one. The history read drops it for
            // them too, and needs no new code to: sender_id is a real user id,
            // so the blocked-sender filter there does not care that the row is
            // a system row rather than something the creator typed.
            //
            // The actor is included rather than echoed separately. There is no
            // optimistic bubble to reconcile here, so their own user room is
            // the right destination and it reaches every device they have.
            //
            // No push. This is a note in the stream, not somebody speaking,
            // and venue_selected has already notified whoever needed telling.
            const memberRows = await pool.query(
              "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted'",
              [flockId]
            );
            const hiddenFromActor = new Set(selectInvisible);
            for (const m of memberRows.rows) {
              if (hiddenFromActor.has(m.user_id)) continue;
              io.to(`user:${m.user_id}`).emit('new_message', systemRow);
            }
          } catch (fanErr) {
            console.error('venue_set system row fan-out error:', fanErr.message);
          }
        }
      }
    } catch (err) {
      console.error('select_venue error:', err);
      socket.emit('error', { message: 'Failed to select venue' });
    }
  });

  // --- Crowd level updates (for venue owners) ---

  socket.on('crowd_update', async (data) => {
    try {
      if (!allowEvent(socket, 'crowd_update', 6, 60_000)) return;
      const { venue_id, level } = data; // level: 'low' | 'moderate' | 'busy' | 'packed'

      // Round 18: `!venue_id` was the whole check on the id, while join_venue
      // one section up refuses anything that is not shaped like a Google place
      // id before it will even subscribe to `venue:{id}`. Two handlers, one
      // decision — "what is a valid venue room" — and only one of them made it.
      // The gap is reachable through the `user.role === 'admin'` bypass below,
      // which skips the venue_profiles claim that is otherwise what guarantees
      // a real place id: an admin (or anyone holding an admin session) could
      // publish a crowd_update into an arbitrary room name that no client could
      // ever have subscribed to, and a non-string id reached Postgres as a
      // swallowed error instead of a refusal.
      const allowedLevels = ['low', 'moderate', 'busy', 'packed'];
      if (!isPlaceIdShaped(venue_id) || !allowedLevels.includes(level)) {
        socket.emit('error', { message: 'Invalid crowd update data' });
        return;
      }

      // Round 5: role alone is forgeable (venue onboarding self-assigns it).
      // The broadcaster must hold the VERIFIED claim on this exact venue.
      const claim = await pool.query(
        'SELECT 1 FROM venue_profiles WHERE user_id = $1 AND google_place_id = $2 AND verified = true',
        [user.id, venue_id]
      );
      if (claim.rows.length === 0 && user.role !== 'admin') {
        socket.emit('error', { message: 'Only the verified owner can update crowd levels' });
        return;
      }

      // Broadcast to clients watching this venue (its room, not the world).
      //
      // NEVER put a user identifier in this payload. `venue:{id}` is a public
      // feed — any authenticated account may subscribe to any known venue, and
      // that subscription is not filtered by blocks — so `updated_by: user.id`
      // published "this person is at this venue, right now" to anyone who
      // asked, including people they had blocked (audit 2026-08-14). Nothing
      // consumed it. Who set the level is available to the venue's own
      // dashboard through an authenticated REST route; it does not belong here.
      io.to(`venue:${venue_id}`).emit('crowd_update', {
        venue_id,
        level,
        timestamp: Date.now(),
      });
    } catch (err) {
      console.error('crowd_update error:', err.message);
    }
  });

  // --- Cleanup on disconnect ---

  socket.on('disconnect', async (reason) => {
    // First and synchronous, so the line is written even if the cleanup
    // below throws. The integer id only, as on the connect line (server.js),
    // and whether a push token was named, never its value. The times are in
    // the message because the platform's log timestamp runs seconds late.
    const endedAt = Date.now();
    console.log(`Socket disconnected: user ${user && user.id} reason=${String(reason || 'unknown').slice(0, 40)} life=${Math.round((endedAt - connectedAt) / 1000)}s quiet=${Math.round((endedAt - lastInboundAt) / 1000)}s transport=${(socket.conn && socket.conn.transport && socket.conn.transport.name) || '?'} device=${socket.handshake && socket.handshake.auth && socket.handshake.auth.pushToken ? 'yes' : 'no'}`);
    clearBuckets(socket);

    // The presence bookkeeping is decided FIRST and synchronously, so nothing
    // about it depends on the block lookup below succeeding.
    const departures = [];
    for (const [key, users] of roomUsers.entries()) {
      const wasPresent = users.get(socket.id);
      if (users.delete(socket.id)) {
        // Only report offline when the user has NO other socket in this room.
        const stillHere = [...users.values()].some((u) => u.userId === wasPresent.userId);
        if (!stillHere) {
          // `flockId` is the canonical integer join_flock stored (round 23),
          // which is what App.js's === comparisons against REST ids expect.
          departures.push({ key, flockId: wasPresent.flockId !== undefined ? wasPresent.flockId : key });
        }
      }
      if (users.size === 0) roomUsers.delete(key);
    }
    // THE DM HALF GOES FIRST, above the early return: a socket can be sharing
    // in a DM while holding no flock room at all, and `departures.length === 0`
    // ends this handler on the next line.
    //
    // Not block-filtered, deliberately. This peer is already looking at a live
    // pin of where this user is; clearing it can only reduce what they know,
    // and withholding it would leave the location on their screen. That is the
    // opposite trade from the flock presence events, which ADD identity.
    //
    // And only when this was the account's last socket sharing with that peer.
    // A stale socket's late disconnect after a reconnect, or the phone going
    // to the background beside a laptop, must not clear a pin another socket
    // is still feeding; see dmShareCounts.
    for (const receiverId of dmSharingWith) {
      if (dmShareEnded(user.id, receiverId)) {
        io.to(`user:${receiverId}`).emit('dm_member_stopped_sharing', { userId: user.id });
      }
    }
    dmSharingWith.clear();

    // THE TYPING DOTS END WITH THE CONNECTION, also above the early return. A
    // stop only ever goes where this socket's own "typing" went (see
    // typingInFlocks), and through the same gates the stop events use while
    // connected: the flock fan-out skips anyone blocked either way, and a DM
    // peer is told only while the pair is not blocked and still related, the
    // two questions dm_stop_typing asks (the second is also what answers no
    // for a banned peer). Whoever a gate skips loses the name on their own
    // after a few seconds (App.js expires a typing name that is not
    // refreshed). Floating, each with its own catch, so one failed read never
    // holds up the rest of this handler.
    for (const flockId of typingInFlocks) {
      emitToFlockExcludingBlocked(io, flockId, user.id, 'user_stopped_typing', { userId: user.id, flockId })
        .catch((err) => console.error('disconnect stop-typing error:', err.message));
    }
    typingInFlocks.clear();
    for (const receiverId of typingToPeers) {
      Promise.all([
        isBlockedBetweenCached(user.id, receiverId),
        hasDmRelationshipCached(user.id, receiverId),
      ])
        .then(([blocked, related]) => {
          if (!blocked && related) io.to(`user:${receiverId}`).emit('dm_user_stopped_typing', { userId: user.id });
        })
        .catch((err) => console.error('disconnect DM stop-typing error:', err.message));
    }
    typingToPeers.clear();

    // Taken synchronously, like the presence bookkeeping above, so an await
    // below cannot race a tick into it (update_location refuses to register
    // anything once the socket is gone).
    const sharedHere = [...flocksSharedHere];
    flocksSharedHere.clear();

    if (departures.length === 0 && sharedHere.length === 0) return;

    // Round 16: member_offline was the last identity-bearing broadcast that did
    // not obey blocks. `member_joined` (join_flock) has excluded blocked users
    // since round 4/5 on the grounds that "presence is identity"; leaving did
    // not, so a blocked person never saw you arrive and then got told, by name,
    // the moment you went offline. ONE lookup for the whole disconnect, not one
    // per room — a disconnect is rare compared with a message, but a client
    // holding several flocks open should not cost several queries.
    //
    // A LOOKUP THAT FAILS COSTS THE NAME, NEVER THE STOP. This returned here
    // when the block list could not be read, which dropped the location stop
    // along with the presence event, and the stop is the one thing on this
    // path that takes a position OFF somebody's screen. Only member_offline,
    // which carries the name, waits on the lookup now; the stop goes to the
    // recorded holders of the pin regardless (see announceFlockShareEnded).
    let invisible = null;
    try {
      invisible = await getInvisibleUserIds(user.id);
    } catch (err) {
      console.error('disconnect block lookup error:', err.message);
    }
    if (invisible) {
      for (const { key, flockId } of departures) {
        broadcastExcluding(io.to(`flock:${key}`), invisible, 'member_offline', {
          userId: user.id,
          name: user.name,
          flockId,
        });
      }
    }

    // And the location stop, to the pin's audience rather than the room's. A
    // dropped connection is the MOST likely way a share ends without a stop
    // (socket.js tears the socket down the instant the app is backgrounded on
    // native), so this is the path a stale pin actually arrives through. It
    // covers every flock this socket sent a position into, whether or not it
    // still held that flock's room, and every room it was the account's last
    // socket in.
    const ended = new Set(sharedHere);
    for (const { flockId } of departures) {
      const id = asId(flockId);
      if (id !== null) ended.add(id);
    }
    for (const flockId of ended) {
      await announceFlockShareEnded(io, user.id, flockId, { invisible });
    }
  });
}

module.exports = {
  registerHandlers,
  emitToFlockExcludingBlocked,
  // Who may see a reply's quote. routes/messages.js takes it for the REST send,
  // which delivered the quote to people who could not see its author because
  // it had its own copy of the fan-out and none of this rule.
  replyCopies,
  // A row with its quote cut out, for a send whose quote audience could not be
  // decided: the REST twin answers its sender with it, as this file does.
  quoteWithheld,
  // The sender's echo matching token, read the same way on both transports:
  // routes/messages.js validates the REST body's copy through these rather
  // than spelling the shape a second time.
  readClientId,
  ownEcho,
  // A send already stored under its client id (migration 141), asked about by
  // all four send paths before they store anything.
  earlierSend,
  earlierCopy,
  // A saved name or photo, handed to the account's open connections.
  refreshLiveIdentity,
  // What a reaction may be, read the same way by dm_react and by the two REST
  // add routes in routes/messages.js.
  normalizeEmoji,
  // The thumbnail-not-photo rule for a freshly stored row, so the REST send
  // twins fan out the same shape as the socket paths and the history reads.
  toLiveImageShape,
  // The end of a flock location share, for the ways a share ends outside this
  // file: routes/flocks.js calls the first once a sharing member's leave has
  // committed (from the audience it read before the membership row went), and
  // the second once a plan is deleted. Both read the same record of who was
  // handed each pin, which lives here with the fan-out that writes it.
  announceFlockShareEnded,
  announceFlockSharesEnded,
  // The mark alone, for the leave route: set once its membership DELETE has
  // run and before that DELETE commits, so a tick already reading its roster
  // is dropped; the stop itself goes out after the COMMIT.
  markShareEnded,
  // A block-aware audience read once, for the leave and the two plan deletes
  // in routes/flocks.js, which read it under their row lock and announce from
  // it after their COMMIT.
  readFlockAudience,
  // Round 16: exported so routes/ stops reaching for `io.to('flock:'+id)`.
  //
  // Round 18: the migration this note asked for is DONE. It used to read
  // "routes/flocks.js still emits flock_updated, flock_deleted,
  // flock_member_left and attendance_marked into the flock room; each of those
  // should become an emitToFlockMembers call" — all four now go through
  // emitToFlockExcludingBlocked, because each names an actor, and
  // __tests__/takedownLeaks.test.js greps flocks/messages/billing for any
  // surviving `io.to(\`flock:` and fails on one. routes/admin.js and
  // routes/billing.js are the current callers of this function.
  //
  // The `recipients` argument still exists for the one case the membership
  // query cannot serve: deleting a flock CASCADEs flock_members away, so a
  // flock_deleted has to capture its recipients BEFORE the delete.
  //
  // Still outstanding, and not this file's to change: routes/guest.js emits
  // `new_vote` straight into `flock:{id}`. It is anonymous (`voter:{guest:true}`)
  // so nothing leaks, but the room is not a membership list, so members who are
  // not looking at that flock never see the guest's vote arrive.
  emitToFlockMembers,
  // Round 22: routes/admin.js needs to reach the people holding a venue card,
  // and the room name is defined here rather than spelled in the route.
  emitToVenueContentViewers,
  VENUE_CONTENT_ROOM,
  broadcastGuestRsvp,
  // Read receipts (migration 065). The WRITE half lives here because every one
  // of these ends in a block-aware fan-out and that lives here; routes/messages.js
  // imports them rather than re-spelling the predicates, the same way it
  // imports the image constants above. The READ half — which stored fact
  // becomes which word — is utils/messageStatus.js.
  markFlockDelivered,
  markFlockOpened,
  markDmDelivered,
  markDmOpened,
  // The delivery signal, wrapped so an uninspectable broadcaster can never
  // become a claim. routes/messages.js takes it rather than reaching for
  // isUserOnline itself, so both transports fail the same way.
  deliveredToLiveSocket,
  // One shape for the flock receipt, from every writer. routes/messages.js
  // builds one on its send path (where it already holds the moved rows and a
  // second membership query would buy nothing), so it takes the builder rather
  // than spelling the keys a second time and drifting.
  flockReadPayload,
  // A DM's vote tally as each of the two is sent it, each option's deal by
  // that person's venue page. routes/messages.js answers its GET and POST
  // /api/dm/:userId/venue-votes through it, so the REST tally and the
  // dm_new_vote above never tell one person two different things.
  dmVotesFor,
  // And the tally they are built from, one statement for both transports:
  // the voters' names for display and their ids, in the same order.
  DM_VOTE_TALLY_SQL,
  // Exported for tests: the security-relevant decisions, isolated from timers
  // and from Socket.io.
  allowEvent,
  // Round 24: the global packet ceiling that sits in front of the per-event
  // ones, exported so a test can drive it without a real Socket.io socket.
  allowPacket,
  PACKETS_PER_WINDOW,
  PACKET_FLOOD_DISCONNECT,
  // Round 18: the relay ceiling is now bounded per account as well as globally,
  // and the per-account bound is only reachable over ten real minutes of live
  // traffic — so it is asserted against this function directly rather than
  // through a handler that the event rate limiter would gate first.
  alreadyRelayed,
  RELAY_NEW_KEYS_PER_USER,
  clearBuckets,
  trackUserSocket,
  evaluateSession,
  revalidateSession,
  staleFlockRooms,
  __resetRateLimiters,
  MAX_SOCKETS_PER_USER,
  USER_LIMIT_MULTIPLIER,
  // server.js sizes the REST body limit from this, so the two transports cannot
  // drift apart again without someone editing the number they share.
  CHAT_IMAGE_MAX_BYTES,
  checkInboundImage,
  // One byte-typer for every chat/story image write path — routes/messages.js
  // and routes/stories.js import it (never re-implement it), the same way they
  // import the constants above.
  restampImageMime,
  // What the write paths actually call: restamp, then strip EXIF/XMP/IPTC.
  sanitizeStoredImage,
  IMAGE_TOO_LARGE_MESSAGE,
  IMAGE_FORMAT_MESSAGE,
  EMPTY_MESSAGE,
  MESSAGE_TOO_LONG_MESSAGE,
};
