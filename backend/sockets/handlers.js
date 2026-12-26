const jwt = require('jsonwebtoken');
const pool = require('../config/database');
const { stripHtml } = require('../utils/sanitize');
// Tells an animated image's refusal apart from a safety refusal.
const { moderateChatText, moderateVenueText, TEXT_REJECTED_MESSAGE, VENUE_REJECTED_MESSAGE: VENUE_TEXT_REJECTED_MESSAGE, moderateImage, imageRejectionMessage } = require('../utils/moderation');
const { sanitizeVenueData, safeVenuePhotoUrl } = require('../utils/venuePayload');
// EXIF/XMP/IPTC removal for the bytes that actually get stored.
const { stripDataUrlMetadata } = require('../utils/imageMetadata');
const VENUE_REJECTED_MESSAGE = "That venue card couldn't be shared.";
const {
  isBlockedBetween, isBlockedOrBannedBetween, isBlockedBetweenCached, getInvisibleUserIds,
} = require('../utils/blocks');
const { voteDealsFor, verifyFlockMember: verifyMembership } = require('../routes/venues');
const { isPlaceIdShaped, isKnownVenue } = require('../utils/places');
const {
  hasDmRelationship,
  hasDmRelationshipCached,
  invalidateDmRelationshipCache,
  NOT_CONNECTED_MESSAGE,
} = require('../utils/relationships');
// Means delivered to a device, never opened: a laptop tab left open is not somebody reading.
const { pushIfOfflineDebounced, isUserOnline } = require('../services/pushHelper');
// Single source of truth in middleware/auth.js.
const { TOKEN_ALGORITHMS, tokenVersionOf } = require('../middleware/auth');

// Which of an account's sockets are in which plan, for the location stop on disconnect.
const roomUsers = new Map(); // String(flockId) -> Map(socketId -> { userId, flockId })

// Stored, and sent to every member with each page of history. routes/messages.js imports it.
const CHAT_IMAGE_MAX_BYTES = 1024 * 1024;
// A bad thumbnail is dropped, never the message.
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
const EMPTY_MESSAGE = 'Message is required';
const MESSAGE_TOO_LONG_MESSAGE = 'Message too long (max 5000 characters)';

// The typeof matters: a regex test coerces, so an array holding a data URL would pass it.
function checkInboundImage(image_url) {
  if (image_url === undefined || image_url === null || image_url === '') return null;
  if (typeof image_url !== 'string'
      || !/^data:image\/(png|jpe?g|gif|webp);base64,/.test(image_url)) {
    return { ok: false, message: IMAGE_FORMAT_MESSAGE };
  }
  if (Buffer.byteLength(image_url, 'utf8') > CHAT_IMAGE_MAX_BYTES) {
    return { ok: false, message: IMAGE_TOO_LARGE_MESSAGE };
  }
  return { ok: true };
}

// A stored photo's type is the one its bytes say, not the one the sender declared.
const IMAGE_BYTE_SIGNATURES = {
  jpeg: [Buffer.from([0xff, 0xd8, 0xff])],
  png:  [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
  gif:  [
    Buffer.from([0x47, 0x49, 0x46, 0x38, 0x37, 0x61]),  // GIF, version 87a
    Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]),  // GIF, version 89a
  ],
  // 'RIFF' alone also opens WAV and AVI; 'WEBP' at offset 8 makes it an image.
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
  // Browsers ignore whitespace in the payload, so 64 leading spaces would hide the real type.
  const head = Buffer.from(
    imageUrl.slice(comma + 1).replace(/\s+/g, '').slice(0, 64),
    'base64'
  );
  const format = sniffImageFormat(head);
  const mime = format && SNIFFED_MIME[format];
  if (!mime) return imageUrl;
  return `data:${mime};base64,${imageUrl.slice(comma + 1)}`;
}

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

// Wider than one socket's, so a phone and an open laptop tab both work.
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

// Events nobody registered are only metered here.
const PACKETS_PER_WINDOW = 300;
const PACKET_WINDOW_MS = 10_000;

const PACKET_FLOOD_DISCONNECT = PACKETS_PER_WINDOW * 3;

function allowPacket(socket) {
  if (allowEvent(socket, '__packet', PACKETS_PER_WINDOW, PACKET_WINDOW_MS)) return true;
  // Only packets already refused are charged here.
  if (!allowEvent(socket, '__packet_refused', PACKET_FLOOD_DISCONNECT, PACKET_WINDOW_MS)) {
    try { socket.disconnect(true); } catch (_) { /* already gone */ }
  }
  return false;
}

// The oldest sockets go, so the current device always wins over stale tabs.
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

// Handlers speak from `socket.user`, so a changed name or photo reaches the next message through
// this.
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

// The recipient holds one pin per person and clears it on the first stop, so shares are counted.
const dmShareCounts = new Map(); // "actorId:receiverId" -> sockets currently sharing

function dmShareBegan(actorId, receiverId) {
  const key = `${actorId}:${receiverId}`;
  dmShareCounts.set(key, (dmShareCounts.get(key) || 0) + 1);
}

// True when this was the account's last socket sharing with the pair.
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

// Records who this tick's pin went to; returns who has fallen out of its audience.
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

// Everyone holding this sharer's pin, forgotten as it is read.
function takePinHolders(flockId, sharerId) {
  const bySharer = flockPinHolders.get(flockId);
  if (!bySharer) return [];
  const held = bySharer.get(sharerId);
  bySharer.delete(sharerId);
  if (bySharer.size === 0) flockPinHolders.delete(flockId);
  return held ? [...held] : [];
}

// `f:<flock>` for a whole plan, `s:<flock>:<sharer>` for one person. Set before any await.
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

// Tests reset the process-wide state with this.
function __resetRateLimiters() {
  socketBuckets.clear();
  userBuckets.clear();
  userSockets.clear();
  dmShareCounts.clear();
  flockPinHolders.clear();
  shareEndMarks.clear();
}

// Checked again every minute, so a password change or a deleted account closes the socket.
const SESSION_RECHECK_MS = 60_000;

// Why this connection must die, or null.
function evaluateSession(decoded, row) {
  if (!row) return 'account_deleted';
  if (row.is_banned) return 'account_suspended';
  if (tokenVersionOf(decoded?.tv) !== tokenVersionOf(row.token_version)) return 'session_revoked';
  return null;
}

// Returns the reason the socket was cut, or null.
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

    if (Number(decoded?.userId) !== Number(socket.user?.id)) {
      revokeSession(socket, 'session_revoked');
      return 'session_revoked';
    }

    // routes/flocks.js takes people out of rooms directly, which roomUsers cannot see. Before
    // anything that can throw.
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

    if (socket.user) Object.assign(socket.user, row);

    // Membership is checked at join and then trusted, and the room carries budgets and bill shares.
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

// A room name that does not parse is stale.
function staleFlockRooms(rooms, allowedFlockIds) {
  const allowed = new Set([...(allowedFlockIds || [])].map((id) => String(id)));
  return [...(rooms || [])]
    .filter((r) => typeof r === 'string' && r.startsWith('flock:'))
    .filter((r) => !allowed.has(r.slice('flock:'.length)));
}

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

// Both add routes in routes/messages.js apply this.
const ONE_EMOJI = /^(?:\p{Regional_Indicator}{2}|[0-9#*]\u{FE0F}?\u{20E3}|\p{Extended_Pictographic}(?:\u{FE0F}|\p{Emoji_Modifier})?(?:[\u{E0020}-\u{E007E}]+\u{E007F})?)(?:\u{200D}\p{Extended_Pictographic}(?:\u{FE0F}|\p{Emoji_Modifier})?)*$/u;
const MAX_EMOJI_CODE_POINTS = 10;
function normalizeEmoji(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length > MAX_EMOJI_CODE_POINTS * 2) return null;
  if (!ONE_EMOJI.test(trimmed)) return null;
  if ([...trimmed].length > MAX_EMOJI_CODE_POINTS) return null;
  return trimmed;
}

// A malformed one is dropped, never refused, so it cannot cost the message.
const CLIENT_ID_SHAPE = /^[A-Za-z0-9_-]{1,64}$/;
function readClientId(value) {
  return typeof value === 'string' && CLIENT_ID_SHAPE.test(value) ? value : null;
}

// Only ever emitted to the sender's own account.
function ownEcho(row, clientId, extra = {}) {
  return { ...row, ...extra, ...(clientId ? { client_id: clientId } : {}) };
}

// A connection can drop between the insert and the echo, with the row stored.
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

// Live photos go as thumbnails; the viewer fetches the original. With no thumbnail the image stays,
// or the photo would arrive as nothing.
function toLiveImageShape(row) {
  if (row && row.thumb_url) row.image_url = null;
  if (row) delete row.client_id;
  return row;
}

// opts.db is the client of a caller holding the plan's row FOR UPDATE.
async function readFlockAudience(flockId, actorId, opts = {}) {
  const db = opts.db || pool;
  const members = await db.query(
    "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted' AND user_id != $2",
    [flockId, actorId]
  );
  let invited = [];
  if (opts.includeInvited) {
    // Somebody holding an invite card hears a changed time or place, and a deletion, too.
    const rows = await db.query(
      "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'invited' AND user_id != $2",
      [flockId, actorId]
    );
    invited = rows.rows.map((m) => m.user_id);
  }
  const invisible = await getInvisibleUserIds(actorId, db);
  return { members: members.rows.map((m) => m.user_id), invited, invisible };
}

// Reaches each accepted member, skipping anyone blocked either way with the actor.
async function emitToFlockExcludingBlocked(io, flockId, actorId, event, payload, opts = {}) {
  const audience = opts.audience || await readFlockAudience(flockId, actorId, opts);
  const invisible = new Set(audience.invisible);
  for (const id of [...audience.members, ...(audience.invited || [])]) {
    if (invisible.has(id)) continue;
    io.to(`user:${id}`).emit(event, payload);
  }
}

// Who may see a reply's quote, for this file and POST /api/flocks/:id/messages.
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
  // Before the first await, so a tick already reading its roster is dropped.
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

// Called once a delete has committed, when the roster is gone, so it tells the recorded holders.
// Never throws.
function announceFlockSharesEnded(io, rawFlockId) {
  const flockId = asId(rawFlockId);
  if (!io || flockId === null) return;
  // Even with no holders recorded: a first tick may still be reading its roster.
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

// Receipts (migration 065). Both the REST and the socket paths go through these, and each ends in a
// block-aware fan-out.

// False for anything it cannot inspect: a false no costs a moment, a false yes is a false receipt.
function deliveredToLiveSocket(io, userId) {
  try {
    return isUserOnline(io, userId);
  } catch (_) {
    return false;
  }
}

// One shape from every writer, so a client can merge on userId. `name` is optional.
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

// Forward only. Membership is the UPDATE's own predicate, so a non-member moves nothing.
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

// A taken-down or unsent message is gone from every read, so it makes no receipt either.
const DM_RECEIPT_SCOPE = `
      receiver_id = $1 AND sender_id = $2
  AND COALESCE(is_hidden, false) = false AND sender_deleted_at IS NULL
  AND ($3::int IS NULL OR id <= $3)`;

// The block check fails closed. opts.blockChecked is for a caller that has just run it on this
// pair.
async function markDmDelivered(io, receiverId, senderId, upToId, opts = {}) {
  if (!receiverId || !senderId || Number(receiverId) === Number(senderId)) return [];
  if (!opts.blockChecked && await isBlockedBetween(receiverId, senderId)) return [];
  const upTo = upToId == null ? null : asId(upToId);
  if (upToId != null && upTo === null) return [];
  const result = await pool.query(
    `UPDATE direct_messages SET delivered_at = NOW()
      WHERE ${DM_RECEIPT_SCOPE} AND delivered_at IS NULL AND opened_at IS NULL
      RETURNING id`,
    [receiverId, senderId, upTo]
  );
  const ids = result.rows.map((r) => r.id);
  if (ids.length && io) {
    // To the sender's room only.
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

// The sockets with a venue's reviews and promotions on screen, so a takedown can clear them. Not
// the crowd room.
const VENUE_CONTENT_ROOM = (placeId) => `venue_content:${placeId}`;

// Returns whether it emitted.
function emitToVenueContentViewers(io, placeId, event, payload) {
  if (!io || !isPlaceIdShaped(placeId)) return false;
  io.to(VENUE_CONTENT_ROOM(placeId)).emit(event, payload);
  return true;
}

// Guests have no socket, so routes/guest.js calls this.
async function broadcastGuestRsvp(io, flockId, payload) {
  return emitToFlockMembers(io, flockId, 'guest_rsvp', payload);
}

// Answers a function from a person's id to the tally they are sent: a drink deal reaches only
// somebody known to be 21.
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

// `voters` holds names, all that older clients read; `voter_ids` finds your own vote when two
// people share a name.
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

      if (!roomUsers.has(key)) roomUsers.set(key, new Map());
      roomUsers.get(key).set(socket.id, { userId: user.id, flockId });
    } catch (err) {
      console.error('join_flock error:', err);
      socket.emit('error', { message: 'Failed to join flock room' });
    }
  });

  socket.on('leave_flock', async (rawFlockId) => {
    const flockId = asId(rawFlockId);
    const key = flockId !== null ? String(flockId) : String(rawFlockId);
    socket.leave(`flock:${key}`);
    forgetPresence(key, socket.id);
  });

  // Only a known venue, so a socket cannot mint arbitrary room names.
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

  // Not a flag on join_venue: the crowd room holds different people.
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

  // No shape check: refusing would strand a socket in a room it wants to leave.
  socket.on('leave_venue_content', (data) => {
    const placeId = typeof data === 'string' ? data : data?.placeId;
    if (!placeId) return;
    venueContentRooms.delete(placeId);
    socket.leave(VENUE_CONTENT_ROOM(placeId));
  });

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
      // The message_type label decides nothing.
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

      // The free refusals (format, size) come before any query.
      if (imageCheck && !imageCheck.ok) {
        socket.emit('error', { message: imageCheck.message });
        return;
      }

      // Before image moderation, so a non-member cannot spend a paid Vision call.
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
        // The same number as imageSpendLimiter in server.js, checked by
        // __tests__/imageSpendLimits.test.js.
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
      // Moderated like its image, and dropped on any failure.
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
        // A banned author's words are withheld from every live copy (replyCopies).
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
          socket.emit('error', { message: 'That message is no longer there to reply to.', ...(clientId ? { client_id: clientId } : {}) });
          return;
        }
      }

      // A ban drops the sockets, but a handler already running carries on.
      if (imageCheck) {
        const senderBan = await pool.query('SELECT 1 FROM users WHERE id = $1 AND is_banned IS TRUE', [user.id]);
        if (senderBan.rows.length > 0) {
          revokeSession(socket, 'account_suspended');
          return;
        }
      }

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
      // A large base64 avatar would go to every member with every message.
      message.sender_image =
        (user.profile_image_url && user.profile_image_url.length <= 12000)
          ? user.profile_image_url
          : null;
      message.reactions = [];
      if (replyRow) {
        // The same five fields as the REST twin and the history read. The client uses sender_id to
        // hide a blocked person's words.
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
        // A quote is a second path to a blocked or banned member's words.
        const [copyForSend, stillMember] = await Promise.all([
          replyCopies(message, replyRow),
          verifyMembership(flockId, user.id),
        ]);
        copyFor = copyForSend;
        const preview = (message_text || '').substring(0, 100);
        // Only the echo carries 'sent': a receipt on somebody else's row means nothing.
        const echo = ownEcho(copyFor(user.id), clientId, { status: 'sent' });
        if (stillMember) io.to(`user:${user.id}`).emit('new_message', echo);
        else socket.emit('new_message', echo);
        for (const m of members.rows) {
          if (invisible.has(m.user_id)) continue;
          io.to(`user:${m.user_id}`).emit('new_message', copyFor(m.user_id));
          // Not awaited, so an uncaught rejection here would end the process.
          pushIfOfflineDebounced(io, m.user_id,
            `${user.name} in ${flockName}`,
            preview,
            { type: 'flock_message', flockId: String(flockId), senderId: String(user.id), messageId: String(message.id) }
          ).catch(() => {});
        }

        // A member with a live socket has the bytes, so they count as delivered. One UPDATE for all
        // of them, told to the sender alone.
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
        // Every other device reads the row from history.
        socket.emit('new_message', ownEcho(copyFor ? copyFor(user.id) : quoteWithheld(message), clientId));
        socket.emit('error', { message: 'Message saved, but live delivery is delayed.' });
      }
    } catch (err) {
      console.error('send_message error:', err);
      socket.emit('error', { message: 'Failed to send message' });
    }
  });

  // So the disconnect can say "stopped typing" for this socket.
  const typingInFlocks = new Set();
  const typingToPeers = new Set();

  socket.on('typing', async (rawFlockId) => {
    if (!allowEvent(socket, 'typing', 60, 10_000)) return;
    const flockId = asId(rawFlockId);
    if (flockId === null) return;
    if (!(await verifyMembership(flockId, user.id))) return;
    // A socket that went during the check has no disconnect left to take this back.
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

  // So the disconnect ends these shares even when the socket has left the room.
  const flocksSharedHere = new Set();

  socket.on('update_location', async (data) => {
    try {
      if (!allowEvent(socket, 'update_location', 30, 10_000)) return;
      const { lat, lng } = data || {};
      const flockId = asId(data?.flockId);

      // NaN and Infinity are numbers, and would reach every map as null.
      if (flockId === null || !isLatLng(lat, lng)) return;
      // A stop announced during the reads below moves this, and the tick is dropped
      // (markShareEnded).
      const endMark = shareEndMark(flockId, user.id);
      if (!(await verifyMembership(flockId, user.id))) {
        // Told from memory, so a non-member's tick costs no query.
        await announceFlockShareEnded(io, user.id, flockId, { roster: false });
        return;
      }

      // No cache on purpose: a stale one would send exact coordinates to somebody just blocked, or
      // gone from the plan.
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
      // Optional: intent, how they are travelling and, for a car, spare seats.
      const travel = data && typeof data === 'object' ? data : {};
      if (travel.intent === 'omw' || travel.intent === 'need_ride') payload.intent = travel.intent;
      if (travel.mode === 'walk' || travel.mode === 'drive' || travel.mode === 'transit') payload.mode = travel.mode;
      if (payload.mode === 'drive' && Number.isInteger(travel.seats) && travel.seats >= 0 && travel.seats <= 8) {
        payload.seats = travel.seats;
      }
      // The socket may have gone during the reads above.
      if (socket.disconnected) return;
      // So may the share: a stop, a leave or a deleted plan.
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
    const flockId = asId(data?.flockId);
    if (flockId === null) return;
    flocksSharedHere.delete(flockId);
    // Before the await, so a tick already in flight is dropped now.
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

      // The same relationship check as POST /api/dm/:userId.
      const receiverId = asId(data?.receiverId);
      if (receiverId === null || receiverId === user.id) return;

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
        // The send's own id, so the app knows which message to put on a friend request.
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
        // The same number as imageSpendLimiter in server.js, checked by
        // __tests__/imageSpendLimits.test.js.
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
          // Foreign, hidden, or nonexistent reply target. Said out loud, as REST's 400 is.
          socket.emit('error', { message: 'That message is no longer there to reply to.', ...(clientId ? { client_id: clientId } : {}) });
          return;
        }
      }

      // Same venue-card sanitizing as the flock send path.
      const dmVenueCheck = sanitizeVenueData(venue_data);
      if (!dmVenueCheck.ok) {
        socket.emit('error', { message: VENUE_REJECTED_MESSAGE });
        return;
      }

      // Moderated like its image, and dropped on any failure.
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

      // Asked again: the image check can take seconds, and somebody may have blocked or been banned
      // since.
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

      // This row is the relationship, so the cached "not connected" is now wrong.
      invalidateDmRelationshipCache(user.id, receiverId);

      // The thumbnail, not the photo, on both copies below (toLiveImageShape).
      const msg = toLiveImageShape(result.rows[0]);
      msg.sender_name = user.name;
      // Same oversized-avatar guard as the flock send path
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

      // After the sender's own new_dm echo, so the client has a row to attach it to.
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
      socket.emit('error', { message: 'Failed to send message' });
    }
  });

  // App Store version 1.0 reacts to a DM only through these two events; later versions use REST.
  // The same is_hidden rule as POST /api/dm/messages/:id/react.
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
      // A banned counterpart ends the thread here too. Uncached, because this writes a row.
      if (!(await hasDmRelationship(user.id, counterpart))) return;

      await pool.query(
        `INSERT INTO dm_emoji_reactions (dm_id, user_id, emoji) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [dmId, user.id, emoji]
      );

      // The account room and not this socket, so the reactor's other devices hear it too.
      const payload = { dmId, emoji, userId: user.id, userName: user.name };
      socket.to(`user:${counterpart}`).emit('dm_reaction_added', payload);
      io.to(`user:${user.id}`).emit('dm_reaction_added', payload);
    } catch (err) {
      console.error('dm_react error:', err);
    }
  });

  // Not filtered on is_hidden, like the DELETE twin in routes/messages.js: a reaction made
  // before a takedown can still be taken back.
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
      // This wrote dm_venue_votes rows into any pair the caller named.
      if (!(await hasDmRelationship(user.id, receiverId))) return;

      const u1 = Math.min(user.id, receiverId);
      const u2 = Math.max(user.id, receiverId);

      // Serialized on the pair and the voter with an advisory lock.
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

      // `withUserId` names the other side, so it differs for each recipient.
      const votesOf = await dmVotesFor(votes.rows, [receiverId, user.id]);
      const tally = { voter: { userId: user.id, name: user.name }, venue_name };
      socket.to(`user:${receiverId}`).emit('dm_new_vote', { ...tally, votes: votesOf(receiverId), withUserId: user.id });
      // The account's room, or the voter's other devices would not hear it.
      io.to(`user:${user.id}`).emit('dm_new_vote', { ...tally, votes: votesOf(user.id), withUserId: receiverId });
    } catch (err) {
      console.error('dm_vote_venue error:', err);
    }
  });

  socket.on('dm_pin_venue', async (data) => {
    try {
      if (!allowEvent(socket, 'dm_pin_venue', 20, 10_000)) return;
      const { venue_name, venue_address, venue_id, venue_rating, venue_photo_url } = data;
      const receiverId = asId(data?.receiverId); // not parseInt, which reads "7abc" as 7
      if (receiverId === null || receiverId === user.id || !venue_name) return;
      if (await isBlockedBetween(user.id, receiverId)) return;
      // Without this a stranger could overwrite two other people's pinned venue.
      if (!(await hasDmRelationship(user.id, receiverId))) return;
      const u1 = Math.min(user.id, receiverId);
      const u2 = Math.max(user.id, receiverId);
      const safeName = stripHtml(typeof venue_name === 'string' ? venue_name.trim() : '').slice(0, 255);
      const safeVenueId = typeof venue_id === 'string' ? venue_id.slice(0, 256) : null;
      // Google's text is screened as Google's text (moderateVenueText).
      if (!moderateVenueText(safeName, safeVenueId).allowed) return;
      const safeAddress = typeof venue_address === 'string' ? stripHtml(venue_address.trim()).slice(0, 512) : null;
      if (safeAddress && !moderateVenueText(safeAddress, safeVenueId).allowed) return;
      // venue_rating is NUMERIC(2,1).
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
      // The account room rather than this socket, so the pinner's other devices redraw too.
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
    // A stop that arrived during the reads marks the pair, and this position is not sent.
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
    // Quiet while another socket of this account is still sharing.
    if (dmSharingWith.delete(receiverId)) dmShareEnded(user.id, receiverId);
    if (dmShareLive(user.id, receiverId)) return;
    socket.to(`user:${receiverId}`).emit('dm_member_stopped_sharing', { userId: user.id });
  });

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

  // Only a client saying "this thread is on screen" may set an open receipt.
  const RECEIPT_LIMIT = 30;
  const RECEIPT_WINDOW_MS = 10_000;

  socket.on('dm_ack', async (data) => {
    if (!allowEvent(socket, 'receipt', RECEIPT_LIMIT, RECEIPT_WINDOW_MS)) return;
    const withUserId = asId(data?.withUserId);
    if (withUserId === null) return;
    // Absent means everything from this person.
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
    // A flock watermark is an id, so an unreadable one records nothing.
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

  socket.on('disconnect', async (reason) => {
    // First and synchronous, so the line is written even if the cleanup below throws.
    const endedAt = Date.now();
    console.log(`Socket disconnected: user ${user && user.id} reason=${String(reason || 'unknown').slice(0, 40)} life=${Math.round((endedAt - connectedAt) / 1000)}s quiet=${Math.round((endedAt - lastInboundAt) / 1000)}s transport=${(socket.conn && socket.conn.transport && socket.conn.transport.name) || '?'} device=${socket.handshake && socket.handshake.auth && socket.handshake.auth.pushToken ? 'yes' : 'no'}`);
    clearBuckets(socket);

    // Decided before any await, so a failed block lookup cannot change it.
    const departures = [];
    for (const [key, users] of roomUsers.entries()) {
      const wasPresent = users.get(socket.id);
      if (users.delete(socket.id)) {
        // Not while the account has another socket in this room.
        if (![...users.values()].some((u) => u.userId === wasPresent.userId)) departures.push(wasPresent.flockId);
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

    // A failed lookup must never cost the stop, which takes a position off somebody's screen.
    let invisible = null;
    try {
      invisible = await getInvisibleUserIds(user.id);
    } catch (err) {
      console.error('disconnect block lookup error:', err.message);
    }
    const ended = new Set(sharedHere);
    for (const flockId of departures) ended.add(flockId);
    for (const flockId of ended) {
      await announceFlockShareEnded(io, user.id, flockId, { invisible });
    }
  });
}

module.exports = {
  registerHandlers,
  emitToFlockExcludingBlocked,
  replyCopies,
  quoteWithheld,
  readClientId,
  ownEcho,
  earlierSend,
  earlierCopy,
  // A saved name or photo, handed to the account's open connections.
  refreshLiveIdentity,
  // What a reaction may be, for the two add routes in routes/messages.js.
  normalizeEmoji,
  toLiveImageShape,
  announceFlockShareEnded,
  announceFlockSharesEnded,
  markShareEnded,
  readFlockAudience,
  emitToFlockMembers,
  emitToVenueContentViewers,
  VENUE_CONTENT_ROOM,
  broadcastGuestRsvp,
  markFlockDelivered,
  markFlockOpened,
  markDmDelivered,
  markDmOpened,
  deliveredToLiveSocket,
  flockReadPayload,
  dmVotesFor,
  DM_VOTE_TALLY_SQL,
  // Exported for tests.
  allowEvent,
  PACKETS_PER_WINDOW,
  PACKET_FLOOD_DISCONNECT,
  clearBuckets,
  trackUserSocket,
  evaluateSession,
  revalidateSession,
  staleFlockRooms,
  __resetRateLimiters,
  MAX_SOCKETS_PER_USER,
  USER_LIMIT_MULTIPLIER,
  // server.js sizes the REST body limit from this.
  CHAT_IMAGE_MAX_BYTES,
  checkInboundImage,
  restampImageMime,
  // What the write paths actually call: restamp, then strip EXIF/XMP/IPTC.
  sanitizeStoredImage,
  readImageThumb,
  IMAGE_TOO_LARGE_MESSAGE,
  IMAGE_FORMAT_MESSAGE,
  EMPTY_MESSAGE,
  MESSAGE_TOO_LONG_MESSAGE,
};
