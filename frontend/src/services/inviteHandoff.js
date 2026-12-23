// Invite handoff — carrying an invite token across the auth round trip.

import { joinFlockByInviteToken } from './api';
import { emitPushNavigation } from './pushNavigation';

const KEY = 'flock_pending_invite';

// A stashed invite is a promise to do something the moment an account exists, and a
// promise with no expiry is a surprise.
const TTL_MS = 24 * 60 * 60 * 1000;

// Mirrors the server's param('token').isLength({ min: 8, max: 64 }) in
// backend/routes/guest.js.
const TOKEN_MIN = 8;
const TOKEN_MAX = 64;

// Safari private mode, "block all cookies", and a corrupt value all throw or return
// nonsense here.
function read() {
  try {
    const raw = window.localStorage.getItem(KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function write(value) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(value));
  } catch {
    /* see read() */
  }
}

export function forgetInvite() {
  try { window.localStorage.removeItem(KEY); } catch { /* see read() */ }
}

const looksLikeToken = (t) =>
  typeof t === 'string' && t.length >= TOKEN_MIN && t.length <= TOKEN_MAX;

/** Stash the invite this person is trying to accept. */
const looksLikeGuestToken = (t) =>
  typeof t === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t);

export function rememberInvite(token, extra = {}) {
  if (!looksLikeToken(token)) return false;
  write({
    token,
    at: Date.now(),
    // Carried only so the app can say the flock's name while it is joining.
    flockName: typeof extra.flockName === 'string' ? extra.flockName.slice(0, 80) : null,
    // The guest identity this person used on the invite page, if they RSVPed by name
    // before joining.
    guestToken: looksLikeGuestToken(extra.guestToken) ? extra.guestToken : null,
  });
  return true;
}

// website/GuestInvite.js keeps one identity per invite link it answered, under
// `flock_guest_<link token>`, as { guestToken, name, ...
const GUEST_KEY_PREFIX = 'flock_guest_';
const MAX_CARRIED_GUEST_TOKENS = 20;

const wholeName = (name) => String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');

export function storedGuestTokens({ name, linkToken } = {}) {
  const account = wholeName(name);
  const out = [];
  // No name, or a first name alone: nothing here can say which person it is.
  if (!account || !account.includes(' ')) return out;
  try {
    const keys = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith(GUEST_KEY_PREFIX)) keys.push(key);
    }
    for (const key of keys) {
      if (out.length >= MAX_CARRIED_GUEST_TOKENS) break;
      if (linkToken && key !== `${GUEST_KEY_PREFIX}${linkToken}`) continue;
      let entry = null;
      try { entry = JSON.parse(window.localStorage.getItem(key) || 'null'); } catch { entry = null; }
      if (!entry || typeof entry !== 'object' || !looksLikeGuestToken(entry.guestToken)) continue;
      // Already retired by an earlier join, so there is nothing left for this one to retire.
      if (entry.joined === true) continue;
      if (wholeName(entry.name) !== account) continue;
      const token = entry.guestToken.toLowerCase();
      if (!out.includes(token)) out.push(token);
    }
  } catch {
    /* see read() */
  }
  return out;
}

/** The stashed invite, or null. Expired entries are cleaned up on the way out. */
export function pendingInvite() {
  const saved = read();
  if (!saved || !looksLikeToken(saved.token)) {
    if (saved) forgetInvite();
    return null;
  }
  const at = Number(saved.at);
  if (!Number.isFinite(at) || Date.now() - at > TTL_MS || at > Date.now() + 60000) {
    forgetInvite();
    return null;
  }
  return {
    token: saved.token,
    flockName: saved.flockName || null,
    guestToken: looksLikeGuestToken(saved.guestToken) ? saved.guestToken : null,
    // Left by the guest page when the plan's starter is keeping it.
    ...(saved.keep === true ? { keep: true } : {}),
  };
}

// website/GuestInvite.js leaves the name a guest answered under in the tab that taps Join.
const JOIN_NAME_KEY = 'flock_join_name';

/** That name, for the sign-up form in the same tab, when it belongs to the stashed invite. */
export function pendingGuestName() {
  const saved = pendingInvite();
  if (!saved || !saved.guestToken) return '';
  try {
    const entry = JSON.parse(window.sessionStorage.getItem(JOIN_NAME_KEY) || 'null');
    if (!entry || entry.token !== saved.token || entry.guestToken !== saved.guestToken || typeof entry.name !== 'string') return '';
    return entry.name.trim().slice(0, 80);
  } catch {
    return '';
  }
}

/** The sign-up form took the name: a later sign-up in this tab starts empty. */
export function forgetGuestName() {
  try { window.sessionStorage.removeItem(JOIN_NAME_KEY); } catch { /* nothing kept */ }
}

/** Redeem a stashed invite, if there is one. */
export async function redeemPendingInvite() {
  const saved = pendingInvite();
  if (!saved) return null;

  try {
    const result = await joinFlockByInviteToken(saved.token, saved.guestToken || undefined);
    forgetInvite();
    const flockId = Number(result && result.flockId);
    if (!Number.isInteger(flockId) || flockId <= 0) return null;
    return {
      flockId,
      flockName: (result && result.flockName) || saved.flockName || null,
      joined: !!(result && result.joined),
    };
  } catch (err) {
    const status = err && err.status;
    const unverified = err?.data?.emailVerificationRequired === true;
    const keep = unverified || (err && err.isNetworkError);
    if (!keep && (status === 404 || status === 409 || status === 429 || status === 400 || status === 403)) {
      forgetInvite();
    }
    // The one refusal the person can do something about, and the sheet that
    // offers it.
    if (unverified) {
      return { needsEmailVerification: true, flockName: saved.flockName || null };
    }
    if (!keep && status >= 400 && status < 500) {
      const said = err && err.data && typeof err.data.error === 'string' ? err.data.error.trim() : '';
      return {
        refused: true,
        message: said || "That invite link didn't work. Ask them to send it again.",
        flockName: saved.flockName || null,
      };
    }
    return null;
  }
}

/** Reuses the push-navigation bus rather than inventing a second way to open a flock. */
export function openJoinedFlock(result) {
  if (!result || !Number.isInteger(result.flockId)) return false;
  emitPushNavigation({ screen: 'flock', flockId: result.flockId, type: 'invite_link' });
  return true;
}

const inviteHandoff = {
  rememberInvite, pendingInvite, pendingGuestName, forgetGuestName, forgetInvite, redeemPendingInvite, openJoinedFlock, storedGuestTokens,
};
export default inviteHandoff;
