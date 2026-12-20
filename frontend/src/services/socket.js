import { io } from 'socket.io-client';
import { travelFields } from '../lib/travel';
import { getToken, BASE_URL, storedSessionIsThisTabs } from './api';
import { sameSignIn } from '../lib/sessionIdentity';
import { dropGooglePhotoLinks } from '../lib/avatarImage';

let socket = null;
let socketToken = null;

/** The fix needs the server to be able to tell WHICH device a connection speaks for. */
let devicePushToken = null;

export function setDevicePushToken(token) {
  const next = typeof token === 'string' && token ? token : null;
  if (next === devicePushToken) return;
  devicePushToken = next;
  // The handshake is fixed at connect time, so a token that arrives or rotates
  // mid-session only reaches the server on the next one. Rebuild rather than
  // leave the connection claiming a device it no longer is.
  if (socket && socketToken) {
    const stale = socket;
    socket = null;
    dispose(stale);
    connectSocket();
  }
}

/**
 * SUBSCRIPTION REGISTRY — read before changing anything in this file.
 *
 * Every onX(callback) helper below used to do `socket.on(event, callback)`
 * against whatever instance the module variable happened to hold at call
 * time. App.js subscribes once, in effects with empty dependency arrays that
 * never re-run, so those listeners were welded to one specific socket object.
 */
const listeners = new Map(); // event -> Set<callback>

function register(event, callback) {
  if (typeof callback !== 'function') return () => {};
  let bucket = listeners.get(event);
  if (!bucket) {
    bucket = new Set();
    listeners.set(event, bucket);
  }
  if (!bucket.has(callback)) {
    bucket.add(callback);
    // Attaching to the live socket is an optimisation, not the source of truth.
    if (socket) socket.on(event, callback);
  }
  return () => {
    const set = listeners.get(event);
    if (set) {
      set.delete(callback);
      if (set.size === 0) listeners.delete(event);
    }
    if (socket) socket.off(event, callback);
  };
}

function applyRegistry(instance) {
  listeners.forEach((bucket, event) => {
    bucket.forEach((callback) => instance.on(event, callback));
  });
}

/** Room registry — the same idea as the subscription registry, for membership. */
const joinedFlocks = new Map(); // String(flockId) -> the id as the caller gave it
// The two venue registries count HOLDERS rather than simply record that this client wants
// the room, because two screens can hold the same venue room at once.
const joinedVenues = new Map(); // place id -> how many screens want the live sensor and check-in feed
const joinedVenueContent = new Map(); // place id -> how many open cards want its reviews and promotions

function replayRooms(instance) {
  joinedFlocks.forEach((flockId) => instance.emit('join_flock', flockId));
  // A Map hands its forEach the VALUE first, and the value in both of these is a
  // reference count, so the place id is the SECOND argument.
  joinedVenues.forEach((_holders, placeId) => instance.emit('join_venue', { placeId }));
  joinedVenueContent.forEach((_holders, placeId) => instance.emit('join_venue_content', { placeId }));
}

// Rooms are per-identity, unlike subscriptions.
function clearRooms() {
  joinedFlocks.clear();
  joinedVenues.clear();
  joinedVenueContent.clear();
}

// Fully dispose an instance so it can never keep reconnecting in the background.
function dispose(instance) {
  if (!instance) return;
  try { instance.removeAllListeners(); } catch { /* already torn down */ }
  try { instance.disconnect(); } catch { /* already torn down */ }
}

/** These are the exact strings middleware/auth.js's authenticateSocket puts on the error. */
const FATAL_AUTH_ERRORS = [
  'no token provided',
  'user not found',
  'session expired',
  'account suspended',
  'authentication failed',
];

// A server still running code from before SOCKET_RETRYABLE_MESSAGE existed
// answers a database blip with 'Authentication failed' too, so a few in a row,
// not one, ends the retry loop, and an explicit reconnect (online / tab-visible
// / reconnectSocket) always gets another chance.
const FATAL_AUTH_STRIKES = 3;
let fatalAuthStrikes = 0;

function isFatalAuthError(message) {
  const m = String(message || '').toLowerCase();
  return FATAL_AUTH_ERRORS.some((known) => m.includes(known));
}

/** A refusal from the server's middleware is different. */
const RETRY_BASE_MS = 1000;
const RETRY_MAX_MS = 30000;
let retryTimer = null;
let retryAttempt = 0;

function cancelRetry() {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
}

function scheduleRetry(instance) {
  cancelRetry();
  const ceiling = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(retryAttempt, 10));
  retryAttempt += 1;
  const delay = ceiling * (0.5 + Math.random());
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (socket !== instance || instance.connected || instance.active || isHidden()) return;
    instance.connect();
  }, delay);
}

function createSocket(token) {
  // A fresh instance starts with a clean slate.
  fatalAuthStrikes = 0;
  retryAttempt = 0;
  cancelRetry();
  const instance = io(BASE_URL, {
    // pushToken names the device this connection speaks for.
    auth: devicePushToken ? { token, pushToken: devicePushToken } : { token },
    transports: ['websocket', 'polling'],
    reconnection: true,
    // Retry forever instead, but cap the delay at 30s so a backend outage does not turn
    // every open client into a load generator.
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 30000,
    randomizationFactor: 0.5,
  });

  instance.on('connect', () => {
    fatalAuthStrikes = 0;
    retryAttempt = 0;
    cancelRetry();
    // Re-enter every room this client believes it is in.
    replayRooms(instance);
  });
  instance.on('connect_error', (err) => {
    console.warn('Socket connection error:', err?.message);
    if (isFatalAuthError(err?.message) && !err?.data?.retryable) {
      fatalAuthStrikes += 1;
      if (fatalAuthStrikes >= FATAL_AUTH_STRIKES) {
        // Stop the loop. Clearing socketToken means the next connectSocket(),
        // after a fresh sign-in say, rebuilds instead of reusing this instance.
        socketToken = null;
        cancelRetry();
        try { instance.disconnect(); } catch { /* already torn down */ }
        return;
      }
    } else {
      fatalAuthStrikes = 0;
    }
    // Still `active` means the manager's own loop has this (a transport failure).
    if (!instance.active) scheduleRetry(instance);
  });
  instance.on('error', (data) => {
    console.warn('Socket error:', data?.message);
  });

  // socket.io runs onAny listeners first, with the same payload objects the named
  // listeners then get.
  if (typeof instance.onAny === 'function') {
    instance.onAny((_event, ...payload) => {
      for (const part of payload) {
        try { dropGooglePhotoLinks(part); } catch { /* left as it came */ }
      }
    });
  }

  applyRegistry(instance);
  return instance;
}

export function connectSocket() {
  const token = getToken();
  if (!token) return null;
  // A token another tab stored for a different account is never dialled from
  // this one. The rebuild below is for this tab's own sign-in as somebody
  // else; from a tab still showing the first account it streamed the second
  // account's messages into the first one's screen (services/api.js, WHOSE
  // TAB THIS IS). That tab reloads instead.
  if (!storedSessionIsThisTabs(token)) return null;

  if (socket) {
    // Reuse the existing instance whatever its state.
    if (socketToken === token) {
      // Only nudge a socket that has genuinely given up.
      if (!socket.connected && !socket.active) socket.connect();
      return socket;
    }
    // Different token (account switch): the old connection is authenticated
    // as the previous user and must go, not linger.
    const stale = socket;
    socket = null;
    clearRooms();
    dispose(stale);
  }

  socketToken = token;
  socket = createSocket(token);
  return socket;
}

export function getSocket() {
  return socket;
}

/** Force a fresh connection attempt. */
export function reconnectSocket() {
  if (!socket) return connectSocket();
  if (socket.connected) return socket;
  const token = getToken();
  if (!token) return null;
  if (token !== socketToken) return connectSocket(); // rebuilds with new auth
  // Tear the stalled attempt down first, then dial now.
  if (socket.active) {
    try { socket.disconnect(); } catch { /* mid-teardown */ }
  }
  // This dial replaces any retry the connect_error handler had scheduled.
  cancelRetry();
  socket.connect();
  return socket;
}

export function disconnectSocket() {
  const stale = socket;
  socket = null;
  socketToken = null;
  cancelRetry();
  // Rooms do NOT survive, for the opposite reason subscriptions do: a room is a fact
  // about one authenticated connection, not a standing request by a component.
  clearRooms();
  dispose(stale);
}

const NUDGE_INTERVAL_MS = 2000;
let lastNudge = 0;

function isHidden() {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

function nudge() {
  if (!socket || socket.connected) return;
  // 'online' fires whenever the device regains a network, and it fires whether or not
  // anybody is looking at this app.
  if (isHidden()) return;
  const now = Date.now();
  if (now - lastNudge < NUDGE_INTERVAL_MS) return;
  lastNudge = now;
  reconnectSocket();
}

/**
 * Nobody would ever have diagnosed that: the app is open, the messages are there when you
 * look, and the phone is simply silent forever.
 */
const HIDDEN_GRACE_MS = 15000;
let hiddenTimer = null;

function isNativeShell() {
  return typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.() === true;
}

function cancelHiddenTimer() {
  if (hiddenTimer) {
    clearTimeout(hiddenTimer);
    hiddenTimer = null;
  }
}

// Give the connection up without forgetting anything.
function releaseWhileHidden(force = false) {
  hiddenTimer = null;
  if (!force && typeof document !== 'undefined' && document.visibilityState !== 'hidden') return;
  if (!socket || !socket.active) return;
  try { socket.disconnect(); } catch { /* already torn down */ }
}

// The throttle on nudge() exists to stop a flapping connection from becoming a retry
// storm.
function nudgeNow() {
  lastNudge = Date.now();
  if (!socket || socket.connected) return;
  reconnectSocket();
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', nudge);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      cancelHiddenTimer();
      nudgeNow();
      return;
    }
    cancelHiddenTimer();
    if (isNativeShell()) {
      releaseWhileHidden();
      return;
    }
    hiddenTimer = setTimeout(releaseWhileHidden, HIDDEN_GRACE_MS);
  });
  // This is best effort by definition and costs nothing when it does not run.
  window.addEventListener('pagehide', () => {
    cancelHiddenTimer();
    releaseWhileHidden(true);
  });
  // api.js fires this after a 401 proves the token dead and clears it.
  window.addEventListener('flock-session-expired', () => {
    disconnectSocket();
  });
  // api.js fires this when it has renewed the session. See adoptRefreshedToken.
  window.addEventListener('flock-token-refreshed', () => {
    adoptRefreshedToken();
  });
}

/**
 * services/api.js renews the session before its access token runs out. The
 * server authenticated this connection once, at the handshake, with the old
 * token, and its recheck (backend/sockets/handlers.js revalidateSession) cuts
 * the connection with session_expired the minute that token runs out, however
 * healthy the session is. So the connection re-dials with the new token now,
 * while the old one still has hours left.
 */
function adoptRefreshedToken() {
  const token = getToken();
  if (!socket || !token || token === socketToken) return;
  const held = socketToken || (socket.auth && socket.auth.token);
  if (!held || !sameSignIn(token, held)) return;
  socketToken = token;
  socket.auth = devicePushToken ? { token, pushToken: devicePushToken } : { token };
  if (socket.connected || socket.active) {
    try { socket.disconnect(); } catch { /* mid-teardown */ }
    socket.connect();
  } else if (!isHidden()) {
    fatalAuthStrikes = 0;
    socket.connect();
  }
}

// Join is an intent, not a one-shot emit: it is remembered so the reconnect
// handler above can re-enter the room. See the room registry note.
export function joinFlock(flockId) {
  if (flockId == null) return;
  joinedFlocks.set(String(flockId), flockId);
  if (socket?.connected) socket.emit('join_flock', flockId);
}

export function leaveFlock(flockId) {
  if (flockId == null) return;
  // Forget it even while offline.
  joinedFlocks.delete(String(flockId));
  if (socket?.connected) socket.emit('leave_flock', flockId);
}

// --- Venue rooms (live sensor + check-in feed) ---

/**
 * What a Set could not express is that `venue:{placeId}` is joined by two
 * independent effects in App.js. The map bottom sheet joins it for whatever
 * venue is active, keyed on that venue alone, so its claim outlives a change of
 * screen. The venue owner's dashboard joins the same room for the owner's own
 * place id while that screen is up. A verified owner who taps their own venue on
 * the map and then opens their dashboard is therefore holding one room twice,
 * which the server is perfectly happy about, since socket.join on a room you
 * already hold does nothing.
 */
export function joinVenueRoom(placeId) {
  if (!placeId) return;
  joinedVenues.set(placeId, (joinedVenues.get(placeId) || 0) + 1);
  if (socket?.connected) socket.emit('join_venue', { placeId });
}

export function leaveVenueRoom(placeId) {
  if (!placeId) return;
  const held = joinedVenues.get(placeId) || 0;
  if (held > 1) {
    joinedVenues.set(placeId, held - 1);
    return;
  }
  // Forgotten even while offline, for the reason leaveFlock gives: a room let go
  // during an outage must not be re-entered by the next replay.
  joinedVenues.delete(placeId);
  if (held === 1 && socket?.connected) socket.emit('leave_venue', { placeId });
}

// `venue:{placeId}` is the crowd feed: joined from the map bottom sheet and
// from the venue owner's own dashboard. `venue_content:{placeId}` is the set of
// screens holding the PUBLIC reviews and promotions a moderator takedown has to
// retract from, and the venue detail card that holds them also opens from a
// flock card, a search result and a chat share, with no map pin involved.
// backend/sockets/handlers.js explains at length why merging the two would both
// miss viewers and reach people who hold none of that state.
export function joinVenueContentRoom(placeId) {
  if (!placeId) return;
  joinedVenueContent.set(placeId, (joinedVenueContent.get(placeId) || 0) + 1);
  if (socket?.connected) socket.emit('join_venue_content', { placeId });
}

export function leaveVenueContentRoom(placeId) {
  if (!placeId) return;
  const held = joinedVenueContent.get(placeId) || 0;
  if (held > 1) {
    joinedVenueContent.set(placeId, held - 1);
    return;
  }
  joinedVenueContent.delete(placeId);
  if (held === 1 && socket?.connected) socket.emit('leave_venue_content', { placeId });
}

export function onVenueSensorUpdate(callback) {
  return register('venue_sensor_update', callback);
}

export function onVenueCheckin(callback) {
  return register('venue_checkin', callback);
}


// A message carries text, an image, or both.
export function sendMessage(flockId, messageText, opts = {}) {
  if (!socket?.connected) return false;
  socket.emit('send_message', {
    flockId,
    message_text: messageText || '',
    message_type: opts.message_type || 'text',
    venue_data: opts.venue_data || null,
    image_url: opts.image_url || null,
    thumb_url: opts.thumb_url || null,
    reply_to_id: opts.reply_to_id || null,
    // This send's own id, handed back on the sender's echo so App.js settles exactly the
    // bubble that sent it.
    ...(opts.client_id ? { client_id: opts.client_id } : {}),
  });
  return true;
}

// A caption passed here is carried instead of discarded.
export function sendImageMessage(flockId, imageUrl, opts = {}) {
  return sendMessage(flockId, opts.message_text || '', {
    ...opts,
    message_type: 'image',
    image_url: imageUrl,
  });
}

export function startTyping(flockId) {
  if (socket?.connected) {
    socket.emit('typing', flockId);
  }
}

export function stopTyping(flockId) {
  if (socket?.connected) {
    socket.emit('stop_typing', flockId);
  }
}

export function onNewMessage(callback) {
  return register('new_message', callback);
}

export function onUserTyping(callback) {
  return register('user_typing', callback);
}

export function onUserStoppedTyping(callback) {
  return register('user_stopped_typing', callback);
}

/**
 * The server's generic refusal channel: moderation rejections, rate limits,
 * "that photo is too large", "you can no longer message this user". Every one
 * of those is a sentence written for a person, and the REST twin of the same
 * refusal already becomes a toast — over the socket they only ever reached
 * console.warn, so a send the server threw out failed in silence.
 */
export function onSocketError(callback) {
  return register('error', callback);
}

/** The connection going away, on whichever instance is current. */
export function onSocketDisconnect(callback) {
  return register('disconnect', callback);
}

// --- Direct messages ---

export function socketSendDm(receiverId, messageText, opts = {}) {
  if (!socket?.connected) return false;
  socket.emit('send_dm', {
    receiverId,
    // `|| ''` for the same reason as sendMessage above: message_text is NOT
    // NULL on both tables, and api.js's sendDM already normalises it this way.
    message_text: messageText || '',
    message_type: opts.message_type || 'text',
    venue_data: opts.venue_data || null,
    image_url: opts.image_url || null,
    thumb_url: opts.thumb_url || null,
    reply_to_id: opts.reply_to_id || null,
    // See sendMessage above.
    ...(opts.client_id ? { client_id: opts.client_id } : {}),
  });
  return true;
}

export function onNewDm(callback) {
  return register('new_dm', callback);
}

export function dmStartTyping(receiverId) {
  if (socket?.connected) {
    socket.emit('dm_typing', { receiverId });
  }
}

export function dmStopTyping(receiverId) {
  if (socket?.connected) {
    socket.emit('dm_stop_typing', { receiverId });
  }
}

export function onDmUserTyping(callback) {
  return register('dm_user_typing', callback);
}

export function onDmUserStoppedTyping(callback) {
  return register('dm_user_stopped_typing', callback);
}

// The names are the wire event names with a `send` in front, so grepping
// either half of a receipt finds the other: `dm_open` here, `dm_open` in
// backend/sockets/handlers.js, `PUT /api/dm/:userId/opened` in
// backend/routes/messages.js.

/**
 * `upToId` is optional and absent means "everything from this person", which
 * is what a catch-up ack means and exactly what GET /api/dm/:userId already
 * claims on the server when it answers a thread read.
 */
export function sendDmAck(withUserId, upToId) {
  if (!socket?.connected) return false;
  socket.emit('dm_ack', {
    withUserId,
    // Written this way rather than `upToId: upToId || undefined` because 0 is not a
    // message id and a falsy check would silently widen a bounded ack to the whole
    // thread.
    ...(upToId == null ? {} : { upToId }),
  });
  return true;
}

/** "A person has this DM thread on screen." OPENED. */
export function sendDmOpen(withUserId, upToId) {
  if (!socket?.connected) return false;
  socket.emit('dm_open', {
    withUserId,
    ...(upToId == null ? {} : { upToId }),
  });
  return true;
}

/** The flock twin of sendDmAck. */
export function sendFlockAck(flockId, upToId) {
  if (!socket?.connected) return false;
  if (upToId == null) return false;
  socket.emit('flock_ack', { flockId, upToId });
  return true;
}

/** "A person has this flock's chat on screen." OPENED. */
export function sendFlockOpen(flockId, upToId) {
  if (!socket?.connected) return false;
  if (upToId == null) return false;
  socket.emit('flock_open', { flockId, upToId });
  return true;
}

/**
 * `dm_delivered` / `dm_opened`: `{ withUserId, messageIds }`, and they reach the SENDER's
 * room alone.
 */
export function onDmDelivered(callback) {
  return register('dm_delivered', callback);
}

export function onDmOpened(callback) {
  return register('dm_opened', callback);
}

/**
 * `flock_read`: `{ flockId, userId, name?, lastDeliveredMessageId,
 * lastOpenedMessageId }`, one member's pair of watermarks.
 *
 * `name` IS OPTIONAL AND OFTEN ABSENT. The send-time delivery sweep in
 * backend/sockets/handlers.js updates every online member in one statement and
 * has their ids and nothing else, so it emits without a name. A client that
 * merges these on `userId` against the roster GET /api/flocks/:id/messages
 * handed it never needs one; a client that trusted the event to carry a name
 * would drop half its readers out of "Opened by 3".
 */
export function onFlockRead(callback) {
  return register('flock_read', callback);
}

/* The pin list changed (migration 068). */
export function onFlockPinsChanged(callback) {
  return register('flock_pins_changed', callback);
}

// DM reactions
// Each answers whether the emit happened. A guarded emit over a dead socket
// used to return nothing, so the caller drew nothing, stored nothing and
// said nothing; the screen now falls back to REST when this answers false.
export function dmReact(dmId, emoji, receiverId) {
  if (!socket?.connected) return false;
  socket.emit('dm_react', { dmId, emoji, receiverId });
  return true;
}

export function dmRemoveReact(dmId, emoji, receiverId) {
  if (!socket?.connected) return false;
  socket.emit('dm_remove_react', { dmId, emoji, receiverId });
  return true;
}

export function onDmReactionAdded(callback) {
  return register('dm_reaction_added', callback);
}

export function onDmReactionRemoved(callback) {
  return register('dm_reaction_removed', callback);
}

// The caller needs the answer, so it gets one.
export function dmVoteVenue(receiverId, venueName, venueId) {
  if (!socket?.connected) return false;
  socket.emit('dm_vote_venue', { receiverId, venue_name: venueName, venue_id: venueId });
  return true;
}

export function onDmNewVote(callback) {
  return register('dm_new_vote', callback);
}

// DM pinned venue
// Same contract as dmReact: false means nothing left the device, and the
// caller persists over REST instead of letting the pin revert on the next load.
export function dmPinVenue(receiverId, venueData) {
  if (!socket?.connected) return false;
  socket.emit('dm_pin_venue', { receiverId, venue_name: venueData.name, venue_address: venueData.addr, venue_id: venueData.place_id, venue_rating: venueData.rating, venue_photo_url: venueData.photo_url });
  return true;
}

export function onDmVenuePinned(callback) {
  return register('dm_venue_pinned', callback);
}

// DM location sharing
export function dmShareLocation(receiverId, lat, lng) {
  if (socket?.connected) socket.emit('dm_share_location', { receiverId, lat, lng });
}

export function dmStopSharingLocation(receiverId) {
  if (socket?.connected) socket.emit('dm_stop_sharing_location', { receiverId });
}

export function onDmLocationUpdate(callback) {
  return register('dm_location_update', callback);
}

export function onDmMemberStoppedSharing(callback) {
  return register('dm_member_stopped_sharing', callback);
}

export function onBlockedBy(callback) {
  return register('blocked_by', callback);
}

// The reverse of blocked_by, to both sides: the thread that closed on the
// block reopens without leaving the screen.
export function onUnblockedBy(callback) {
  return register('unblocked_by', callback);
}

// --- Live location sharing ---

// `travel` is optional: { intent, mode, seats } as lib/travel.js defines them.
export function emitLocation(flockId, lat, lng, travel) {
  if (socket?.connected) {
    socket.emit('update_location', { flockId, lat, lng, ...travelFields(travel) });
  }
}

export function stopSharingLocation(flockId) {
  if (socket?.connected) {
    socket.emit('stop_sharing_location', { flockId });
  }
}

export function onLocationUpdate(callback) {
  return register('location_update', callback);
}

export function onMemberStoppedSharing(callback) {
  return register('member_stopped_sharing', callback);
}

// --- Friend requests ---

export function emitFriendRequest(toUserId) {
  if (socket?.connected) socket.emit('friend_request_sent', { toUserId });
}

export function emitFriendResponse(toUserId, action) {
  if (socket?.connected) socket.emit('friend_request_response', { toUserId, action });
}

export function onFriendRequestReceived(callback) {
  return register('friend_request_received', callback);
}

export function onFriendRequestResponded(callback) {
  return register('friend_request_responded', callback);
}

// --- Availability pulses ---

// A friend setting or clearing their "down tonight" pulse.
export function onAvailabilityUpdated(callback) {
  return register('availability_updated', callback);
}

// --- Flock invites ---

export function emitFlockInvite(flockId, invitedUserIds) {
  if (socket?.connected) {
    socket.emit('flock_invite', { flockId, invitedUserIds });
  }
}

export function emitFlockInviteResponse(flockId, action) {
  if (socket?.connected) {
    socket.emit('flock_invite_response', { flockId, action });
  }
}

export function onFlockInviteReceived(callback) {
  return register('flock_invite_received', callback);
}

export function onFlockInviteResponded(callback) {
  return register('flock_invite_responded', callback);
}

// --- Flock venue votes (real-time) ---

export function onNewVote(callback) {
  return register('new_vote', callback);
}

// --- Venue confirmed ---

export function onVenueSelected(callback) {
  return register('venue_selected', callback);
}

// --- Flock message reactions (real-time) ---

export function onFlockReactionAdded(callback) {
  return register('flock_reaction_added', callback);
}

export function onFlockReactionRemoved(callback) {
  return register('flock_reaction_removed', callback);
}

// routes/safety.js emits this to each qualifying member's own user room after
// it has already emailed their trusted contacts, so by the time this arrives
// the external half has been done and this is the people in the room.
export function onSafetyAlertCancelled(callback) {
  return register('safety_alert_cancelled', callback);
}

export function onSafetyAlert(callback) {
  return register('safety_alert', callback);
}

// --- Flock lifecycle events ---

export function onFlockDeleted(callback) {
  return register('flock_deleted', callback);
}

export function onFlockUpdated(callback) {
  return register('flock_updated', callback);
}

export function onFlockReconfirmOpened(callback) {
  return register('flock_reconfirm_opened', callback);
}
export function onFlockReconfirmed(callback) {
  return register('flock_reconfirmed', callback);
}

export function onFlockMemberLeft(callback) {
  return register('flock_member_left', callback);
}

// routes/flocks.js POST /:id/attendance emits this to each scored member's
// user room, carrying the fresh score. Until this listener existed the emit
// reached the client and fell on the floor: the profile's reliability number
// stayed whatever it was at boot until the next full relaunch.
export function onReliabilityUpdated(callback) {
  return register('reliability_updated', callback);
}

// Unsend fan-outs: the flock one respects block filtering server-side, the
// DM one goes to exactly the two participants.
export function onFlockMessageUnsent(callback) {
  return register('flock_message_unsent', callback);
}

export function onDmMessageUnsent(callback) {
  return register('dm_message_unsent', callback);
}

// Guest RSVPs come in from the public share link, so they never originate in a member's
// client.
export function onGuestRsvp(callback) {
  return register('guest_rsvp', callback);
}

// --- Moderation takedowns ---

/**
 * A moderator took a piece of content down, or put it back.
 *
 * backend/routes/admin.js emits these AFTER the takedown transaction commits,
 * carrying { contentType, contentId, flockId } and nothing else — no moderator,
 * no reason, no reporter. contentType is one of the keys of TAKEDOWN_TARGETS
 * there: flock_message, dm, story, venue_review, venue_promotion, venue_event,
 * guest_rsvp. How far each one reaches differs by type, and the venue types
 * were WIDENED (backend commit fcb3236) after this note first claimed the
 * author or the owner was the whole audience:
 *
 *   venue_review                the author AND every socket in
 *                               venue_content:{placeId}, which is every card
 *                               currently showing that venue's reviews.
 */
export function onContentRemoved(callback) {
  return register('content_removed', callback);
}

export function onModerationReport(callback) {
  return register('moderation_report', callback);
}

export function onContentRestored(callback) {
  return register('content_restored', callback);
}

// Subscribe to send the user back to sign-in instead of leaving them on a screen that has
// quietly gone read-only.
export function onSessionRevoked(callback) {
  return register('session_revoked', callback);
}

// --- Budget events ---

export function onBudgetUpdated(callback) {
  return register('budget_updated', callback);
}

export function onBudgetLocked(callback) {
  return register('budget_locked', callback);
}

export function onBudgetReminder(callback) {
  return register('budget_reminder', callback);
}

// --- Billing events ---

export function onBillCreated(callback) {
  return register('bill_created', callback);
}

export function onShareSettled(callback) {
  return register('share_settled', callback);
}

// The report taken back. Emitted by the unsettle route since it shipped;
// this registration is what was missing on the client.
export function onShareUnsettled(callback) {
  return register('share_unsettled', callback);
}

export function onBillFullySettled(callback) {
  return register('bill_fully_settled', callback);
}

// Sent to each member who still owes, to their personal room, so it arrives wherever in
// the app they are.
export function onBillReminder(callback) {
  return register('bill_reminder', callback);
}

// The tally over every row after a settlement moved.
export function onBillTally(callback) {
  return register('bill_tally', callback);
}

export function onGhostCommitted(callback) {
  return register('ghost_committed', callback);
}
