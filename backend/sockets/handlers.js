const jwt = require('jsonwebtoken');
const pool = require('../config/database');
const { stripHtml } = require('../utils/sanitize');
// imageRejectionMessage, NOT IMAGE_REJECTED_MESSAGE. utils/moderation.js
// documents the function as the thing call sites are supposed to use, and it is
// the only one that can tell the two refusals apart: an image refused for being
// ANIMATED is a policy decision ("try a still photo"), not a safety verdict.
const { moderateText, moderateChatText, moderateVenueText, TEXT_REJECTED_MESSAGE, VENUE_REJECTED_MESSAGE: VENUE_TEXT_REJECTED_MESSAGE, moderateImage, imageRejectionMessage } = require('../utils/moderation');
const { sanitizeVenueData, safeVenuePhotoUrl } = require('../utils/venuePayload');
// EXIF/XMP/IPTC removal for the bytes that actually get stored.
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
// Who may put an account on a plan (migration 133).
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
// Single source of truth in middleware/auth.js.
const { TOKEN_ALGORITHMS, tokenVersionOf } = require('../middleware/auth');

// Track which users are in which rooms for presence.
const roomUsers = new Map(); // String(flockId) -> Map(socketId -> { socketId, userId, name, flockId })

//   * the socket's only ceiling was Socket.IO's 8MB maxHttpBufferSize, which is
//     a frame-size safety valve, not a product decision. It let a ~5.9MB data
//     URL into a TEXT column that is then re-sent to every member on every
//     history page load, and again to every recipient on the live fan-out;
//   * REST's only ceiling was `express.json({ limit: '1mb' })`, an unrelated
//     global that happens to sit in front of the route. Neither number was
//     chosen with the other in mind, so the fallback transport was ~8x narrower
//     than the primary one — and the fallback is the one that comes out when
//     the network is already bad, which is exactly when a big photo hurts.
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

// Wording for the refusals below.
const IMAGE_TOO_LARGE_MESSAGE = 'That photo is too large to send. Try a smaller one.';
const IMAGE_FORMAT_MESSAGE = 'Unsupported image format';
// Matches routes/messages.js's EMPTY_MESSAGE exactly, for the same reason.
const EMPTY_MESSAGE = 'Message is required';
const MESSAGE_TOO_LONG_MESSAGE = 'Message too long (max 5000 characters)';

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
// truncated-signature seam routes/users.js an earlier change closed must not reopen
// here. Signatures are spelled as bytes, not strings, for the same reason
// routes/users.js spells them that way.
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

// Rewrites a data: URL's declared MIME to the sniffed one.
function restampImageMime(imageUrl) {
  if (typeof imageUrl !== 'string') return imageUrl;
  const comma = imageUrl.indexOf(',');
  if (comma < 0) return imageUrl;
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

// Why this is a separate function rather than more work inside restampImageMime:
// that one is a pure re-typer, and its contract ("the payload is byte-for-byte
// untouched, only the prefix moves") is asserted directly by
// __tests__/imageTrust.test.js. That is the right contract for a byte-typer to
// have. Removing metadata is a different job with a different failure mode, so
// it gets its own function and the call sites compose them here, once, instead
// of four times.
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

// Tell the client why it is being cut off, then cut it off.
function revokeSession(socket, reason) {
  try { socket.emit('session_revoked', { reason }); } catch (_) { /* already gone */ }
  try { socket.disconnect(true); } catch (_) { /* already gone */ }
}

// Per-socket AND per-user token buckets for mutating events.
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

// A packet for an event nobody registered is not metered at all, because the meter lives
// inside the handlers.
const PACKETS_PER_WINDOW = 300;
const PACKET_WINDOW_MS = 10_000;

// A client that keeps pushing after everything is being dropped is a script, not a bug,
// so the connection goes.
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

// Oldest sockets are evicted rather than refusing the new one, so a user's current device
// always wins over stale tabs.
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

// Every handler speaks from `socket.user`, a snapshot taken at the handshake
// and refreshed by the session re-check (revalidateSession), which runs once
// a minute. So for up to a minute after somebody saved a new name, each
// message they sent still went out, and was drawn on everybody else's screen,
// under the old one, and their new photo likewise. The routes that write
// those two columns (routes/users.js) call this with what they wrote.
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
  if (userBuckets.size > 5000) {
    const now = Date.now();
    for (const [key, events] of userBuckets) {
      let live = false;
      for (const b of events.values()) { if (now < b.resetAt) { live = true; break; } }
      if (!live) userBuckets.delete(key);
    }
  }
}

// For events that announce a state TRANSITION rather than carry new content (friend
// request sent / answered).
const NOTIFY_ONCE_MS = 10 * 60 * 1000;
const RELAY_MAX_ENTRIES = 20000;
const relayedNotifications = new Map(); // "kind|from|to" -> last delivery ms

// How many DISTINCT relay targets one ACCOUNT may open in a NOTIFY_ONCE_MS window.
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
    if (relayedNotifications.size > RELAY_MAX_ENTRIES) return true;
  }
  relayedNotifications.set(key, now);
  return false;
}

// dm_member_stopped_sharing is an ACCOUNT-level event: the recipient holds one pin per
// user and clears it on the first stop they hear.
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

// So every way a share ends marks it, synchronously, before its own first await:
// `f:<flock>` for the whole plan, `s:<flock>:<sharer>` for one person.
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

// One person's DM share with one peer.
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

// A socket is authenticated once, at the handshake, so it is checked again every minute. Without
// that, a password change, a deleted account or an expired token would not close it.
const SESSION_RECHECK_MS = 60_000;


// Pure: given the token's claims and the CURRENT user row, why (if at all) must this
// connection die?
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
      revokeSession(socket, 'session_expired');
      return 'session_expired';
    }

    // the token is re-verified above, and then the ROW is looked up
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

    // reconcile the presence cache with the ROOM state before
    // anything that can throw. routes/flocks.js revokes room access directly
    // when a membership ends (socketsLeave on leave and on delete), which
    // roomUsers cannot observe — so the departed member's presence entry
    // outlived the revocation for the life of their connection: later joiners
    // were handed a roster naming them as online, and their eventual
    // disconnect announced `member_offline` by name into a flock they had
    // left. An entry whose socket is no longer in the room it claims is stale.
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

    // Refresh the snapshot every handler broadcasts from, so a renamed or demoted account
    // stops speaking under its old name and role.
    if (socket.user) Object.assign(socket.user, row);

    // Flock room membership is checked at join_flock and then trusted for the
    // life of the connection, while `flock:{id}` carries the budget ceiling
    // (routes/budget.js) and per-person bill shares (routes/billing.js).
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

// Anything that is not a plain integer id backed by an accepted membership is stale —
// unparseable room names fail closed.
function staleFlockRooms(rooms, allowedFlockIds) {
  const allowed = new Set([...(allowedFlockIds || [])].map((id) => String(id)));
  return [...(rooms || [])]
    .filter((r) => typeof r === 'string' && r.startsWith('flock:'))
    .filter((r) => !allowed.has(r.slice('flock:'.length)));
}

// Same rule routes/checkin.js applies to an NFC tap, applied to a live
// subscription: the id must be shaped like a Google place id, and it must name
// a venue we already know. the rule used to be copied here and in
// routes/checkin.js, and the comment that stood in this spot asked for a shared
// module. utils/places.js is that module, and both call sites now import it, so
// the security rule has one definition instead of two that can drift.
const MAX_VENUE_ROOMS_PER_SOCKET = 10;

// Bounded to the SERIAL (int4) range these columns actually use.
const MAX_SERIAL_ID = 2147483647;
function asId(value) {
  const n = Number.isInteger(value)
    ? value
    : (typeof value === 'string' && /^\d+$/.test(value.trim()) ? parseInt(value.trim(), 10) : NaN);
  if (!Number.isInteger(n) || n < 1 || n > MAX_SERIAL_ID) return null;
  return n;
}

// Coordinates that are not real coordinates are refused.
function isLatLng(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng)
    && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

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

// The sender's own id for a message, echoed only to them. A malformed one is dropped, never
// refused, so it cannot cost them the message.
const CLIENT_ID_SHAPE = /^[A-Za-z0-9_-]{1,64}$/;
function readClientId(value) {
  return typeof value === 'string' && CLIENT_ID_SHAPE.test(value) ? value : null;
}

// The sender's copy of a row: the receipt's first rung, and the client id when
// the send carried one. Only ever emitted to the sender's own account.
function ownEcho(row, clientId, extra = {}) {
  return { ...row, ...extra, ...(clientId ? { client_id: clientId } : {}) };
}

// Hearing nothing is not the same as not stored: on a connection that drops between the
// insert and the echo the row is there and everybody else has read it.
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

// Sent to the device that asked and to nobody else.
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

// the definition moved to utils/relationships.js so the REST twins in
// routes/messages.js can hold the same rule.

// `emitter` is either `socket.to(room)` (everyone but me) or `io.to(room)` (everyone).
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

// opts.db is the client of a caller inside a transaction that holds the plan's
// row FOR UPDATE (the leave and the two plan deletes in routes/flocks.js).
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

// Block-aware alternative to a flock-room broadcast: emits to each accepted member
// individually, skipping anyone blocked either way with the actor.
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
function quoteWithheld(message) {
  if (!message || !message.reply_to) return message;
  const { reply_to: _withheld, ...rest } = message;
  return rest;
}

// The end of a flock share, told to everyone who may be holding its pin.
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
      // Uncached for the reasons written out above update_location's pair of reads.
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

// `flock:{id}` is NOT a membership list.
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

// Migration 065. Four writers, and they are here rather than in
// routes/messages.js for one reason: a receipt names a PERSON to other people,
// so every one of them ends in a block-aware fan-out, and the block-aware
// fan-out lives in this file. Both transports call these, so the REST door and
// the socket door cannot answer the same question two different ways — the
// rule the image constants at the top of this file already follow.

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
    seatId: Number(row.seat_id) || null,
  };
}

/**
 * The reader's own delivery watermark, moved forward only.
 *
 * Membership is the UPDATE's own predicate, the same shape as unsend and the
 * read cursor in routes/messages.js, so there is no check-then-act window and
 * a non-member simply moves nothing.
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
    await emitToFlockExcludingBlocked(io, id, readerId, 'flock_read',
      flockReadPayload(id, readerId, readerName, result.rows[0]));
  }
  return true;
}

/** The reader's own OPEN watermark. */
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
 */
async function markDmDelivered(io, receiverId, senderId, upToId, opts = {}) {
  if (!receiverId || !senderId || Number(receiverId) === Number(senderId)) return [];
  if (!opts.blockChecked && await isBlockedBetween(receiverId, senderId)) return [];
  const upTo = upToId == null ? null : asId(upToId);
  if (upToId != null && upTo === null) return [];
  // `opened_at IS NULL` adds no filtering: markDmOpened is the only writer of opened_at
  // and sets delivered_at with it, so an undelivered row is always unopened.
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

/** Mark DMs from `senderId` to `receiverId` opened, and tell the sender. */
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

// `venue_content:{placeId}` holds the sockets that have a venue's PUBLIC UGC on
// screen: the reviews and promotions the venue detail card renders from
// /public-reviews and /public-promotions. Its ONE consumer today is the
// moderation takedown in routes/admin.js, which needs to retract a hidden
// review or promotion from every open card rather than only from its author's.
//
// WHY THIS IS NOT `venue:{placeId}`. That room already exists a few hundred
// lines up and it is tempting to reuse. It holds the wrong people in both
// directions:
const VENUE_CONTENT_ROOM = (placeId) => `venue_content:${placeId}`;

// Returns whether it emitted, so a caller (and a test) can tell "delivered to an empty
// room" from "refused to build a room name".
function emitToVenueContentViewers(io, placeId, event, payload) {
  if (!io || !isPlaceIdShaped(placeId)) return false;
  io.to(VENUE_CONTENT_ROOM(placeId)).emit(event, payload);
  return true;
}

// Guest RSVPs come in over an UNAUTHENTICATED share link (routes/guest.js), so
// there is no connected socket to broadcast from — the REST route calls this.
async function broadcastGuestRsvp(io, flockId, payload) {
  return emitToFlockMembers(io, flockId, 'guest_rsvp', payload);
}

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

  // Handlers keep their local try/catch; this is the net.
  const rawOn = socket.on.bind(socket);
  socket.on = (event, handler) =>
    rawOn(event, async (...args) => {
      try {
        await handler(...args);
      } catch (err) {
        console.error(`socket ${event} handler error:`, err.message);
      }
    });

  // One meter over every inbound packet, ahead of the per-event ones (see allowPacket).
  if (typeof socket.use === 'function') {
    socket.use((_packet, next) => {
      if (!allowPacket(socket)) return; // dropped: not calling next() ends it here
      next();
    });
  }

  // Guarded because the test harness's stub sockets have no engine connection.
  const connectedAt = Date.now();
  let lastInboundAt = connectedAt;
  if (socket.conn && typeof socket.conn.on === 'function') {
    socket.conn.on('packet', () => { lastInboundAt = Date.now(); });
  }

  // Cap concurrent connections for this account (see MAX_SOCKETS_PER_USER).
  trackUserSocket(io, socket);

  // Re-verify this connection's session on a timer (see SESSION_RECHECK_MS).
  if (process.env.JWT_SECRET && socket.handshake) {
    const sessionTimer = setInterval(() => { revalidateSession(socket); }, SESSION_RECHECK_MS);
    if (typeof sessionTimer.unref === 'function') sessionTimer.unref();
    socket.on('disconnect', () => clearInterval(sessionTimer));
  }

  // --- Flock room management ---

  socket.on('join_flock', async (rawFlockId) => {
    if (!allowEvent(socket, 'join_flock', 20, 10_000)) return;
    try {
      // An id that names no possible flock is dropped before it can cost a query.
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

      // Bound the number of flock rooms one connection can hold.
      const alreadyIn = [...socket.rooms].some((r) => r === room);
      if (!alreadyIn) {
        const held = [...socket.rooms].filter((r) => typeof r === 'string' && r.startsWith('flock:')).length;
        if (held >= 50) return;
      }
      socket.join(room);

      // Track user presence in the room.
      if (!roomUsers.has(key)) {
        roomUsers.set(key, new Map());
      }
      roomUsers.get(key).set(socket.id, {
        socketId: socket.id,
        userId: user.id,
        name: user.name,
        flockId,
      });

      // Presence is identity, so it obeys blocks like every other live signal (typing,
      // votes, location already do).
      let invisible;
      try {
        invisible = new Set(await getInvisibleUserIds(user.id));
      } catch (_) {
        return;
      }

      broadcastExcluding(socket.to(room), invisible, 'member_joined', {
        userId: user.id,
        name: user.name,
        flockId,
      });

      // routes/flocks.js revokes room access directly when a membership ends
      // (`io.in('user:X').socketsLeave('flock:Y')` on leave, `io.socketsLeave`
      // on delete) — which this cache cannot observe, so a departed member's
      // presence entry survived their revocation for as long as their socket
      // stayed connected, and every later joiner was handed an "online" roster
      // naming someone who had left the flock. The adapter's room set is the
      // authoritative record of who is actually still joined; an entry whose
      // socket the room no longer holds is stale and is purged, not listed.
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
    const flockId = asId(rawFlockId);
    const key = flockId !== null ? String(flockId) : String(rawFlockId);
    const room = `flock:${key}`;
    socket.leave(room);

    // This runs BEFORE the membership lookup so a bad flockId (which makes the query
    // throw) can never leak a roomUsers entry.
    let announce = true;
    if (roomUsers.has(key)) {
      const users = roomUsers.get(key);
      users.delete(socket.id);
      announce = ![...users.values()].some((u) => u.userId === user.id);
      if (users.size === 0) roomUsers.delete(key);
    }

    // Leaving the room and the presence bookkeeping stay unconditional (a removed member
    // must still be able to detach); only the BROADCAST is gated.
    if (flockId === null) return; // a name no real flock can have — nothing to announce
    if (!allowEvent(socket, 'leave_flock', 30, 10_000)) return;
    let isMember = false;
    try { isMember = await verifyMembership(flockId, user.id); } catch (_) { isMember = false; }

    if (announce && isMember) {
      await announceToRoomExcludingBlocked(socket, room, 'member_offline', {
        userId: user.id,
        name: user.name,
        flockId,
      });
    }
  });

  // The subscription itself is now gated too, because "no authorization at all"
  // is the wrong default even for public data:
  //   - the id must LOOK like a Google place id, and
  //   - it must name a venue this system actually knows about, so a socket
  //     cannot mint arbitrary room names (Socket.io keeps a map entry per
  //     room) or silently prepare to receive whatever a future event adds.
  const venueRooms = new Set(); // insertion ordered — oldest is evicted first
  socket.on('join_venue', async (data) => {
    if (!allowEvent(socket, 'join_venue', 30, 10_000)) return;
    const placeId = typeof data === 'string' ? data : data?.placeId;
    if (!isPlaceIdShaped(placeId)) return;
    if (!venueRooms.has(placeId)) {
      if (!(await isKnownVenue(placeId))) return;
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

  // Deliberately a SECOND subscription rather than a flag on join_venue: see
  // the note above emitToVenueContentViewers for why the crowd room is the
  // wrong set of people. A client joins this one when it opens a venue card
  // that is holding reviews or promotions and leaves it when that card closes
  // or changes venue, so the room's membership is the set of screens a takedown
  // can actually retract from.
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
      // send_dm has always read its payload defensively (`data?.receiverId`).
      const { message_type, venue_data, image_url, reply_to_id } = data || {};
      const message_text = stripHtml(typeof data?.message_text === 'string' ? data.message_text.trim() : '');
      // Echo matching only; see readClientId.
      const clientId = readClientId(data?.client_id);

      const flockId = asId(data?.flockId);
      if (flockId === null) {
        socket.emit('error', { message: 'That flock could not be found.' });
        return;
      }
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

      // The FREE image refusals (format, size) stay ahead of the membership query below,
      // matching the REST twin where the validator chain runs before any query.
      if (imageCheck && !imageCheck.ok) {
        socket.emit('error', { message: imageCheck.message });
        return;
      }

      // this query used to sit after image moderation, so a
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

      const earlier = await earlierSend('flock', user.id, clientId, flockId);
      if (earlier && earlier.row) {
        socket.emit('new_message', earlierCopy(earlier.row, user.name, clientId));
        return;
      }
      const storedClientId = earlier ? null : clientId;

      if (imageCheck) {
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
      // sanitizing as the REST path.
      const venueCheck = sanitizeVenueData(venue_data);
      if (!venueCheck.ok) {
        socket.emit('error', { message: VENUE_REJECTED_MESSAGE });
        return;
      }

      // A reply may only reference a message from THIS flock.
      const replyToId = reply_to_id === undefined || reply_to_id === null ? null : asId(reply_to_id);
      let replyRow = null;
      if (reply_to_id !== undefined && reply_to_id !== null && replyToId === null) {
        // A reply target that is not an id at all.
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
          // Foreign, hidden, unsent, or nonexistent target.
          socket.emit('error', { message: 'That message is no longer there to reply to.' });
          return;
        }
      }

      // A ban disconnects the banned account's sockets, but a handler already running
      // carries on.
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
          // imageCheck is non-null exactly when a (validated, moderated) image is
          // present.
          imageCheck ? sanitizeStoredImage(image_url) : null,
          safeThumb,
          replyToId,
          storedClientId,
        ]
      );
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

      // Sender always gets their own echo.
      let copyFor = null;
      try {
        const flockInfo = await pool.query('SELECT name FROM flocks WHERE id = $1', [flockId]);
        const flockName = flockInfo.rows[0]?.name || 'Flock';
        const members = await pool.query(
          "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted' AND user_id != $2",
          [flockId, user.id]
        );
        const invisible = new Set(await getInvisibleUserIds(user.id));
        // A quote is a second path to a blocked or banned member's words, and it needs
        // its own answer here because the fan-out below sends ONE payload object to
        // everybody.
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
        const echo = ownEcho(copyFor(user.id), clientId, { status: 'sent' });
        if (stillMember) io.to(`user:${user.id}`).emit('new_message', echo);
        else socket.emit('new_message', echo);
        for (const m of members.rows) {
          if (invisible.has(m.user_id)) continue;
          io.to(`user:${m.user_id}`).emit('new_message', copyFor(m.user_id));
          // Floating promise: a rejection here is an UNHANDLED rejection, which Node 18+
          // turns into a process exit — the enclosing try only catches what it awaits.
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
        // The message is persisted; other members get it from history on refresh.
        console.error('Message fan-out error (flock msg):', fanoutErr.message);
        // The sending socket only, as before: in this state every other device, the
        // sender's own included, reads the row from history the way the rest of the flock
        // does.
        socket.emit('new_message', ownEcho(copyFor ? copyFor(user.id) : quoteWithheld(message), clientId));
        socket.emit('error', { message: 'Message saved, but live delivery is delayed.' });
      }
    } catch (err) {
      console.error('send_message error:', err);
      socket.emit('error', { message: 'Failed to send message' });
    }
  });

  // --- Typing indicators ---

  // The flocks and DM peers this socket has said "typing" to and not yet "stopped", so
  // the disconnect below can say it for them.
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
      // `new_vote` has two producers — this handler and
      // routes/venues.js — and they disagreed on the shape of `flockId`. The
      // REST route sends `parseInt(flockId, 10)`; this one echoed whatever came
      // off the wire. App.js matches with `f.id !== data.flockId`, a strict
      // comparison against the integer id the API gave it, so a socket vote
      // carrying "42" produced an event every client silently discarded. Same
      // reasoning applies to select_venue and flock_invite_response below.
      const flockId = asId(data?.flockId);
      const venue_name = stripHtml(typeof data.venue_name === 'string' ? data.venue_name.trim() : '');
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

      // One vote per user per flock.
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
          // The write reads the plan's status in the same statement, so it decides for
          // itself; an empty write is read back below.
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
      // blocked users can be stripped from the names list — an earlier change)
      // this grouped by (venue_name, venue_id). The unique key on
      // venue_votes is (flock_id, user_id, venue_name) — venue_id is NOT part
      // of it, and it is nullable — so two members voting for the same place
      // from different entry points (one row carries the Google place id, one
      // carries NULL) produced TWO groups with the same name. The flock then
      // saw "Joe's Bar 1" twice instead of "Joe's Bar 2", and the winner of a
      // vote could be a venue with fewer real supporters. Group by the name
      // alone (the thing the unique key is actually on) and keep one non-null
      // id as the group's representative.
      //
      // routes/venues.js collectVoteRows/tailorVotes builds the same event, and
      // opens with "every tally in this file comes from here so the REST
      // responses, the socket broadcasts and the GET all agree". They did not
      // agree, because this is a second tally that the file's comment does not
      // know about. Four differences, all visible on a phone:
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

  // The flocks this socket has sent a position into, so the disconnect can end those
  // shares whether or not the socket still holds the flock's room.
  const flocksSharedHere = new Set();

  socket.on('update_location', async (data) => {
    try {
      if (!allowEvent(socket, 'update_location', 30, 10_000)) return;
      const { lat, lng } = data || {};
      const flockId = asId(data?.flockId); // an earlier change — see vote_venue

      // see isLatLng — `typeof NaN === 'number'`, so NaN/Infinity
      // used to reach every member's map as a JSON `null`.
      if (flockId === null || !isLatLng(lat, lng)) return;
      // Where this share stood when the tick arrived: a stop announced while the reads
      // below are awaited moves it, and the tick is then dropped (markShareEnded has
      // why).
      const endMark = shareEndMark(flockId, user.id);
      if (!(await verifyMembership(flockId, user.id))) {
        // Whoever is still recorded as holding this pin is told now, from memory, so a
        // stranger's position for a flock they never shared in costs nothing.
        await announceFlockShareEnded(io, user.id, flockId, { roster: false });
        return;
      }

      // WHY THERE IS NO CACHE HERE, which is the obvious next step and is
      // refused on purpose. dm_share_location answers the same question out
      // of a 30-second pair cache, and it may: creating a block INVALIDATES
      // that cache (invalidateBlockCache, called from the block route),
      // which is an earlier change's rule - a fresh block must invalidate a cache on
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
      const [members, invisibleIds] = await Promise.all([
        pool.query(
          "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted' AND user_id != $2",
          [flockId, user.id]
        ),
        getInvisibleUserIds(user.id),
      ]);
      const invisible = new Set(invisibleIds);
      // The stop already carries it (member_stopped_sharing below).
      const payload = { userId: user.id, name: user.name, lat, lng, flockId, timestamp: Date.now() };
      // A position may say what the person is doing with it: intent ('omw' or
      // 'need_ride'), how they are travelling (walk / drive / transit) and, for a car,
      // spare seats.
      const travel = data && typeof data === 'object' ? data : {};
      if (travel.intent === 'omw' || travel.intent === 'need_ride') payload.intent = travel.intent;
      if (travel.mode === 'walk' || travel.mode === 'drive' || travel.mode === 'transit') payload.mode = travel.mode;
      if (payload.mode === 'drive' && Number.isInteger(travel.seats) && travel.seats >= 0 && travel.seats <= 8) {
        payload.seats = travel.seats;
      }
      // The socket may have gone while the reads above were awaited, the race
      // dm_share_location guards against the same way.
      if (socket.disconnected) return;
      // And the same race with every other way a share ends: the sharer's own stop, their
      // leaving the plan, the plan being deleted.
      if (shareEndMark(flockId, user.id) !== endMark) return;
      const audience = [];
      for (const m of members.rows) {
        if (invisible.has(m.user_id)) continue;
        io.to(`user:${m.user_id}`).emit('location_update', payload);
        audience.push(m.user_id);
      }
      for (const id of replacePinHolders(flockId, user.id, audience)) {
        io.to(`user:${id}`).emit('member_stopped_sharing', { userId: user.id, flockId });
      }
      flocksSharedHere.add(flockId);
    } catch (err) {
      console.error('update_location error:', err.message);
    }
  });

  socket.on('stop_sharing_location', async (data) => {
    if (!allowEvent(socket, 'stop_sharing_location', 30, 10_000)) return;
    const flockId = asId(data?.flockId); // an earlier change — see vote_venue
    if (flockId === null) return;
    flocksSharedHere.delete(flockId);
    // Marked before the membership check below is awaited, so a tick already
    // in flight is dropped from this moment, not from when the stop goes out.
    markShareEnded(flockId, user.id);
    try {
      // A lookup that fails reads as "not a member", which still tells the holders.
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

  // Nothing is written, so the write budgets never covered it.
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
      const flockId = asId(data?.flockId); // an earlier change — see vote_venue
      if (flockId === null || !Array.isArray(invitedUserIds) || invitedUserIds.length === 0 || invitedUserIds.length > 25) return;

      if (!(await verifyMembership(flockId, user.id))) {
        socket.emit('error', { message: "You're no longer in this plan." });
        return;
      }

      // And the target must take plan invites from this sender (migration 133).
      const invitedRows = await pool.query(
        `SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'invited' AND user_id = ANY($2::int[])
            AND EXISTS (SELECT 1 FROM users iu WHERE iu.id = flock_members.user_id AND ${INVITE_RELAY_OPEN_SQL})`,
        [flockId, invitedUserIds.map(asId).filter((n) => n !== null), user.id]
      );
      // The plan is read LAST, right before the emits, so the answer is as fresh as it
      // can be.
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
      //   * getInvisibleUserIds is wider than the pair check by exactly one
      //     thing: a banned account is in the set, because every fan-out that
      //     asks this question treats a ban the way it treats a block (see
      //     the note on that function). So a banned invitee no longer gets
      //     the toast, which changes no delivery: middleware/auth.js refuses
      //     a banned account at the socket handshake and revalidateSession
      //     cuts one that is already connected, so `user:{bannedId}` names no
      //     socket to emit to.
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

      // and it names the inviter. Its REST twin (routes/flocks.js
      // POST /:id/invite) has fanned this event out per member skipping blocked
      // pairs since the takedown audit — __tests__/takedownLeaks.js pins it —
      // while the socket producer of the SAME event still handed the inviter's
      // name to anyone in the room who had blocked them. Two transports, one
      // event, one guard: same block-excluded broadcast as
      // flock_invite_responded below, delivery scope (room only) unchanged.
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
      const flockId = asId(data?.flockId); // an earlier change — see vote_venue
      if (flockId === null || !['accepted', 'declined'].includes(action)) return;
      const mem = await pool.query(
        'SELECT status FROM flock_members WHERE flock_id = $1 AND user_id = $2',
        [flockId, user.id]
      );
      if (mem.rows.length === 0 || mem.rows[0].status !== action) return;

      const flockResult = await pool.query('SELECT id, name FROM flocks WHERE id = $1', [flockId]);
      if (flockResult.rows.length === 0) return;

      // this was the last identity-bearing flock-room broadcast that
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

      // The id has to be a whole number and somebody else's. The relationship check is the same one
      // POST /api/dm/:userId makes; the socket is the path the app sends on.
      const receiverId = asId(data?.receiverId);
      if (receiverId === null || receiverId === user.id) return;

      // Same "text or an image" rule as the flock path above, for the same reasons — and
      // these two refusals now SAY something.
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

      const earlier = await earlierSend('dm', user.id, clientId, receiverId);
      if (earlier && earlier.row) {
        socket.emit('new_dm', earlierCopy(earlier.row, user.name, clientId));
        return;
      }
      const storedClientId = earlier ? null : clientId;

      if (dmImageCheck) {
        if (!dmImageCheck.ok) {
          socket.emit('error', { message: dmImageCheck.message });
          return;
        }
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

      const receiver = await pool.query('SELECT id, name FROM users WHERE id = $1 AND is_banned IS NOT TRUE', [receiverId]);
      if (receiver.rows.length === 0) return;

      // A reply may only reference a message from THIS conversation.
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

      // Same venue-card sanitizing as the flock send path.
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

      // This row IS the relationship (hasDmRelationship counts an existing DM), so the
      // cached "not connected" from a moment ago is now wrong.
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
      // And to the whole SENDING ACCOUNT, not this socket alone.
      io.to(`user:${user.id}`).emit('new_dm', ownEcho(msg, clientId, { status: 'sent' }));

      // The dm_delivered receipt lands on the sender's room after their own new_dm echo,
      // which is the order the client needs to have a row to attach it to.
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

  // An earlier change — TAKEDOWN PARITY. POST /api/dm/messages/:id/react looks the
  // message up with `AND COALESCE(is_hidden, false) = false` and answers 404
  // for a moderator-hidden DM; this lookup had no predicate at all, so the same
  // action simply succeeded over the other transport. A client holding the id
  // (every client that saw the message before it was taken down holds it) could
  // keep writing dm_emoji_reactions rows against hidden content and keep
  // pushing `dm_reaction_added` — naming the reactor — at the person the
  // takedown was meant to protect. A guard that only one of two transports has
  // is not a guard.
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

      const removed = await pool.query(
        'DELETE FROM dm_emoji_reactions WHERE dm_id = $1 AND user_id = $2 AND emoji = $3 RETURNING dm_id',
        [dmId, user.id, emoji]
      );
      if (removed.rows.length === 0) return;

      const payload = { dmId, emoji, userId: user.id };
      // The removal is cleanup and stays allowed; the event is contact, and a banned
      // counterpart gets none (the REST twin's rule).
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
      const venue_name = stripHtml(typeof data?.venue_name === 'string' ? data.venue_name.trim() : '').slice(0, 255);
      const venue_id = typeof data?.venue_id === 'string' ? data.venue_id.slice(0, 255) : null;
      if (receiverId === null || receiverId === user.id || !venue_name) return;
      // Google's text is screened as Google's text; see moderateVenueText.
      if (!moderateVenueText(venue_name, venue_id).allowed) {
        socket.emit('error', { message: VENUE_TEXT_REJECTED_MESSAGE });
        return;
      }
      if (await isBlockedBetween(user.id, receiverId)) return;
      // this wrote dm_venue_votes rows into any pair the caller named.
      if (!(await hasDmRelationship(user.id, receiverId))) return;

      const u1 = Math.min(user.id, receiverId);
      const u2 = Math.max(user.id, receiverId);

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

      // `withUserId` names the OTHER side of the conversation this tally belongs to, and
      // it is therefore different for each recipient.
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
      const receiverId = asId(data?.receiverId); // an earlier change: was parseInt, so "7abc" resolved to 7
      if (receiverId === null || receiverId === user.id || !venue_name) return;
      if (await isBlockedBetween(user.id, receiverId)) return;
      // dm_pinned_venues upserts on the (user1, user2) pair, so
      // without this a stranger could overwrite two other people's pinned venue.
      if (!(await hasDmRelationship(user.id, receiverId))) return;
      const u1 = Math.min(user.id, receiverId);
      const u2 = Math.max(user.id, receiverId);
      const safeName = stripHtml(typeof venue_name === 'string' ? venue_name.trim() : '').slice(0, 255);
      const safeVenueId = typeof venue_id === 'string' ? venue_id.slice(0, 256) : null;
      // same screen + photo-proxy-only rule as venue cards. Google's
      // text is screened as Google's text; see moderateVenueText.
      if (!moderateVenueText(safeName, safeVenueId).allowed) return;
      const safeAddress = typeof venue_address === 'string' ? stripHtml(venue_address.trim()).slice(0, 512) : null;
      if (safeAddress && !moderateVenueText(safeAddress, safeVenueId).allowed) return;
      // venue_rating is NUMERIC(2,1): 9.9 is the column's ceiling and Google's scale ends
      // at 5.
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

  // Cached check keeps the per-keystroke cost off the database.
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
    // A dead socket registers nothing.
    if (socket.disconnected) return;
    // The flock tick's race and the flock tick's answer (markShareEnded): the stop marks
    // the pair, and a position that sees the mark move while it read is not sent.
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
    // After the two checks, so a mark only ever names a pair that passed them.
    markDmShareEnded(user.id, receiverId);
    // Withdraw only what this socket added, and stay quiet while another socket of this
    // account is still feeding the pin.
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

  // The `_open` pair is the only thing in the entire backend that may set an
  // open receipt. Not a history fetch, not a push tap, not the unread cursor
  // from migration 056, and not presence: a socket in `user:{id}` proves a
  // connection, and the whole of services/pushHelper.js's presence comment is
  // about why that is not a person looking. Only a client saying, of itself,
  // "this thread is on screen" can make this claim, because it is the only
  // party that knows.
  const RECEIPT_LIMIT = 30;
  const RECEIPT_WINDOW_MS = 10_000;

  socket.on('dm_ack', async (data) => {
    if (!allowEvent(socket, 'receipt', RECEIPT_LIMIT, RECEIPT_WINDOW_MS)) return;
    const withUserId = asId(data?.withUserId);
    if (withUserId === null) return;
    // `upToId` is optional and absent means "everything from this person", which is what
    // a catch-up ack means.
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
      const flockId = asId(data?.flockId); // an earlier change — see vote_venue
      if (flockId === null) return;
      // these went straight from the wire into the flock row and the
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

      // `selected_by` carries the creator's name, and this was the
      // last identity-bearing broadcast on the file that reached the room
      // unfiltered. The precedent is settled in both directions — an earlier change did
      // this to flock_invite_responded here, and routes/flocks.js already
      // block-filters flock_updated, which is the same thing (a plan state
      // change that names who made it). A member who blocked the flock creator
      // was still told, by name, the moment that creator confirmed the venue.
      let selectInvisible;
      try {
        selectInvisible = await getInvisibleUserIds(user.id);
      } catch (_) {
        return;
      }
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

      // Everything above this point tells the room the CURRENT state: the flocks row is
      // updated, the header repaints, a toast fires.
      if (flock.rows[0].venue_name !== venue_name) {
        const systemRow = await writeSystemMessage(flockId, user.id, SYSTEM_KINDS.VENUE_SET, venue_name);
        // Null means the write failed and logged.
        if (systemRow) {
          try {
            systemRow.sender_name = user.name;
            systemRow.reactions = [];
            // Fanned out on the SAME rule as an ordinary message: per member, through the
            // invisible set already computed above, never to the room.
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

      // `!venue_id` was the whole check on the id, while join_venue
      // one section up refuses anything that is not shaped like a Google place
      // id before it will even subscribe to `venue:{id}`. Two handlers, one
      // decision — "what is a valid venue room" — and only one of them made it.
      const allowedLevels = ['low', 'moderate', 'busy', 'packed'];
      if (!isPlaceIdShaped(venue_id) || !allowedLevels.includes(level)) {
        socket.emit('error', { message: 'Invalid crowd update data' });
        return;
      }

      // role alone is forgeable (venue onboarding self-assigns it).
      // The broadcaster must hold the VERIFIED claim on this exact venue.
      const claim = await pool.query(
        'SELECT 1 FROM venue_profiles WHERE user_id = $1 AND google_place_id = $2 AND verified = true',
        [user.id, venue_id]
      );
      if (claim.rows.length === 0 && user.role !== 'admin') {
        socket.emit('error', { message: 'Only the verified owner can update crowd levels' });
        return;
      }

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
    // First and synchronous, so the line is written even if the cleanup below throws.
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
          // `flockId` is the canonical integer join_flock stored,
          // which is what App.js's === comparisons against REST ids expect.
          departures.push({ key, flockId: wasPresent.flockId !== undefined ? wasPresent.flockId : key });
        }
      }
      if (users.size === 0) roomUsers.delete(key);
    }
    for (const receiverId of dmSharingWith) {
      if (dmShareEnded(user.id, receiverId)) {
        io.to(`user:${receiverId}`).emit('dm_member_stopped_sharing', { userId: user.id });
      }
    }
    dmSharingWith.clear();

    // The typing dots end with the connection, also above the early return.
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

    const sharedHere = [...flocksSharedHere];
    flocksSharedHere.clear();

    if (departures.length === 0 && sharedHere.length === 0) return;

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

    // And the location stop, to the pin's audience rather than the room's.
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
  markShareEnded,
  // A block-aware audience read once, for the leave and the two plan deletes
  // in routes/flocks.js, which read it under their row lock and announce from
  // it after their COMMIT.
  readFlockAudience,
  // exported so routes/ stops reaching for `io.to('flock:'+id)`.
  //
  // the migration this note asked for is DONE. It used to read
  // "routes/flocks.js still emits flock_updated, flock_deleted,
  // flock_member_left and attendance_marked into the flock room; each of those
  // should become an emitToFlockMembers call" — all four now go through
  // emitToFlockExcludingBlocked, because each names an actor, and
  // __tests__/takedownLeaks.test.js greps flocks/messages/billing for any
  // surviving `io.to(\`flock:` and fails on one. routes/admin.js and
  // routes/billing.js are the current callers of this function.
  emitToFlockMembers,
  // routes/admin.js needs to reach the people holding a venue card,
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
  // the global packet ceiling that sits in front of the per-event
  // ones, exported so a test can drive it without a real Socket.io socket.
  allowPacket,
  PACKETS_PER_WINDOW,
  PACKET_FLOOD_DISCONNECT,
  // the relay ceiling is now bounded per account as well as globally,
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
