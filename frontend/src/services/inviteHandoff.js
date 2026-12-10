// ---------------------------------------------------------------------------
// INVITE HANDOFF — carrying an invite token across the auth round trip.
//
// The problem this exists for, as reported: "when I send an invite they
// don't get a direct link to being able to text in that flock". Someone opens
// /i/<token> in a group chat, taps the primary action, and has to make an
// account before they can be in the conversation. Making an account is not one
// screen: it is a signup form, or a Google popup, or a native Sign in with
// Apple sheet, followed by a re-render of the whole app from a clean auth
// state. The token lives in the URL of the page they just left. Without
// somewhere to put it, the trip they started is lost at exactly the step that
// makes them a user.
//
// WHY LOCALSTORAGE, AND NOT A URL PARAMETER OR A COOKIE.
//
//   * It has to survive a full page load. /i/<token> and the app are two
//     different entry points in index.js (there is no router), so leaving the
//     invite page for signup is a navigation, not a state change. Component
//     state and anything held in a module are both gone.
//   * It has to survive leaving the app entirely. Sign in with Apple opens a
//     native sheet; Google opens a popup; either can bounce the web view.
//   * A URL parameter was the obvious alternative and is the wrong one. The
//     token is a bearer credential: anyone holding it can read the plan and
//     answer for a guest. index.js's scrubUrlTokens strips exactly two shapes
//     from every analytics and error payload that leaves the device, `/i/<tok>`
//     and `token=`, and a third spelling invented here would ride out to
//     PostHog and Sentry inside $current_url on every pageview of the signup
//     screen. Keeping it out of the URL keeps it out of all of them.
//   * A cookie would ride on every request to the API for no reason, and the
//     app deliberately holds no session cookie at all (the JWT is a header).
//
// The mechanism itself is the one already in the codebase: localStorage is how
// GuestInvite.js remembers a guest identity across visits (`flock_guest_<tok>`)
// and how the theme survives first paint. Same store, same failure handling.
//
// WHAT IS DELIBERATELY NOT HERE: any navigation of its own. This module reads,
// writes, forgets and redeems. The one place that decides where the app goes
// afterwards is App.js's flock load, so the join and the list refresh cannot
// race each other and drop the person on an empty chat screen.
// ---------------------------------------------------------------------------

import { joinFlockByInviteToken } from './api';
import { emitPushNavigation } from './pushNavigation';

const KEY = 'flock_pending_invite';

// A stashed invite is a promise to do something the moment an account exists,
// and a promise with no expiry is a surprise. A day is long enough for "I'll
// sign up tonight" and short enough that an invite from last month does not
// silently pull someone into a plan they have forgotten about.
const TTL_MS = 24 * 60 * 60 * 1000;

// Mirrors the server's param('token').isLength({ min: 8, max: 64 }) in
// backend/routes/guest.js. Anything outside it was never a real token, so it
// is not worth a round trip and is certainly not worth storing.
const TOKEN_MIN = 8;
const TOKEN_MAX = 64;

// Safari private mode, "block all cookies", and a corrupt value all throw or
// return nonsense here. Not remembering is survivable. Throwing on the boot
// path of the whole app is not.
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

/**
 * Stash the invite this person is trying to accept. Called from the invite page
 * immediately before it sends them to signup or login.
 */
const looksLikeGuestToken = (t) =>
  typeof t === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t);

export function rememberInvite(token, extra = {}) {
  if (!looksLikeToken(token)) return false;
  write({
    token,
    at: Date.now(),
    // Carried only so the app can say the flock's name while it is joining.
    // Never used to decide anything: the server is the authority on which
    // flock this token belongs to.
    flockName: typeof extra.flockName === 'string' ? extra.flockName.slice(0, 80) : null,
    // The guest identity this person used on the invite page, if they RSVPed
    // by name before joining. The join presents it so the server can retire
    // that row instead of counting the same person twice. A UUID or nothing.
    guestToken: looksLikeGuestToken(extra.guestToken) ? extra.guestToken : null,
  });
  return true;
}

// ---------------------------------------------------------------------------
// THE GUEST IDENTITIES THIS DEVICE HOLDS FOR THE PERSON SIGNED IN NOW.
//
// website/GuestInvite.js keeps one identity per invite link it answered, under
// `flock_guest_<link token>`, as { guestToken, name, ... }. When the same person
// later accepts that plan's invite in the app, or opens its link with the app
// installed, the join presents the identity so the server can retire the
// by-name answer the membership replaces; without it one person counted twice
// in "going", the roster and both venue tallies. The link page is never told
// a flock id, so the app cannot pick out the one identity for the plan being
// joined. It sends the few it holds, and the server matches only that plan's
// rows (POST /api/flocks/:id/join), so an identity for another plan changes
// nothing.
//
// ONLY THE ONES THAT ARE THIS PERSON'S. A handset gets borrowed, and an answer
// somebody else gave on this browser would, if presented, retire THEIR row, take
// their budget answer out of the total and hand their vote to this account.
// This used to carry every identity whose name began with the signed-in
// person's first name, so one Sam's answer went with a different Sam's
// account. Nothing on this device says which of two people called Sam typed
// "Sam", so an identity is carried only when the name it answered under IS
// the account's whole name (trimmed, case-folded, spaces collapsed, the way
// the server compares guest names), and only when that name is more than one
// word. Anything else stays where it was, which is the state before this
// existed: that person may be counted twice, and nobody else's answer is
// taken. The server applies the same rule to what it is sent
// (backend/utils/guestRsvp.js RETIRE_ON_INVITE_ACCEPT_SQL, which also says
// why a marker naming the account signed in when the answer was typed would
// not be proof of who typed it).
//
// The invite page's own "Join" is a different hand-off: it passes the one
// identity that page showed as theirs (website/GuestInvite.js stashInvite),
// and the server checks that one against the account's name there.
//
// `linkToken` narrows it to the identity kept for one link (the app opening
// /i/<token>). Read failures return what was read so far, never a throw: this
// runs on the tap that accepts an invite.
// ---------------------------------------------------------------------------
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
  // A missing or absurd timestamp reads as expired rather than as immortal:
  // fail toward forgetting, because the failure mode of remembering too long is
  // pulling somebody into a plan they did not ask for.
  if (!Number.isFinite(at) || Date.now() - at > TTL_MS || at > Date.now() + 60000) {
    forgetInvite();
    return null;
  }
  return {
    token: saved.token,
    flockName: saved.flockName || null,
    guestToken: looksLikeGuestToken(saved.guestToken) ? saved.guestToken : null,
  };
}

/**
 * Redeem a stashed invite, if there is one. NEVER rejects: this runs on the
 * app's boot path, and a failed join must not be able to stop the flock list
 * from loading.
 *
 * Resolves to one of three things:
 *
 *   { flockId, flockName, joined }        the trip finished. Open the chat.
 *   { needsEmailVerification, flockName } the join was refused because the
 *                                         account has not confirmed its email.
 *                                         The stash is KEPT and the next boot
 *                                         after they click the link finishes
 *                                         the join by itself.
 *   null                                  nothing to do, or nothing worth
 *                                         saying to the person.
 *
 * WHY THE SECOND ONE EXISTS, AND WHAT IT IS FOR. It is the reported failure:
 * "invite-link signup silently fails to join". A password signup writes
 * users.email_verified FALSE (backend/routes/auth.js), POST /api/guest/:token/
 * join sits behind requireVerified, and this function used to answer that 403
 * with a bare null, the same value it returns when there was no invite at all.
 * So the app could not tell "we tried and they need to confirm their email"
 * apart from "there is nothing here", and the person who had just made an
 * account specifically to get into a plan was dropped on an empty home screen
 * with nothing said. The refusal itself is correct and is not argued with here.
 * Only the silence is fixed: the caller is now told, and App.js already owns a
 * sheet for exactly this error (needsEmailVerification / VerifyEmailSheet).
 *
 * SAFE FOR A CALLER THAT DOES NOT KNOW ABOUT IT YET. The object carries no
 * flockId, so openJoinedFlock below returns false and navigates nowhere, which
 * is precisely what the old null did. A caller that has not been taught the new
 * shape behaves exactly as it did before.
 *
 * WHAT CLEARS THE STASH, and why each one:
 *   success            the trip is finished.
 *   404 / 409          the link was revoked or the plan is over. Retrying it
 *                      tomorrow will not help, and a stash that never clears is
 *                      a request that fires on every single app boot.
 *   429                the flock is full, or this account has hammered the
 *                      route. Same reasoning: another automatic attempt is not
 *                      what is missing.
 *   403 unverified     KEPT. This is the one refusal that resolves itself: they
 *                      click the link in their mail and the next boot finishes
 *                      the join. The TTL still bounds it.
 *   network failure    KEPT. Nothing happened; try again next boot.
 */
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
    // A REFUSAL THAT WILL NOT CHANGE IS SAID, ONCE. The link was turned off,
    // the plan is over or full, or a member has a block with them. This used
    // to answer the same bare null as "nothing to redeem", on the reasoning
    // that a finished trip was not worth interrupting somebody's first
    // seconds in the app. But this is a person who made an account to get
    // into that plan, and landing on an empty home screen with nothing said
    // reads as the app having lost their join. The server wrote a sentence
    // for each case (routes/guest.js POST /:token/join), so that is what is
    // shown; the stash is already cleared above, so it is never said twice.
    // A dropped connection or a server failure still says nothing: the stash
    // is kept and the next boot tries again.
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

/**
 * Open the flock that was just joined. Separate from the redeem so the caller
 * can load its flock list first: the chat screen reads from that list, and
 * navigating before it lands is how you get an empty room.
 *
 * Reuses the push-navigation bus rather than inventing a second way to open a
 * flock. That bus already has exactly one subscriber in App.js, it already
 * knows that opening a flock means selectedFlockId + the chat tab + the
 * chatDetail screen, and it already queues an intent that arrives before the UI
 * has subscribed.
 */
export function openJoinedFlock(result) {
  if (!result || !Number.isInteger(result.flockId)) return false;
  emitPushNavigation({ screen: 'flock', flockId: result.flockId, type: 'invite_link' });
  return true;
}

const inviteHandoff = {
  rememberInvite, pendingInvite, forgetInvite, redeemPendingInvite, openJoinedFlock, storedGuestTokens,
};
export default inviteHandoff;
