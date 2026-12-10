const express = require('express');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { body, param, validationResult } = require('express-validator');
const pool = require('../config/database');
const { rejectIfProfane } = require('../utils/moderation');
// carryGuestVote is the one-vote rule for a guest who becomes a member; the
// join route below uses it on both of its paths, and routes/flocks.js on the
// in-app accept. RETIRE_ON_LINK_JOIN_SQL is which guest row that join may
// retire (whose name it has to carry), and lockVoteSlot the lock it takes
// first; utils/guestRsvp.js has why for both.
const {
  guestEntryId, carryGuestVote, lockVoteSlot, RETIRE_ON_LINK_JOIN_SQL, goingCount,
} = require('../utils/guestRsvp');
// Shape before content — see validators/shape.js. This router is the only
// UNAUTHENTICATED write surface in the app and every value it takes is
// re-broadcast to the flock, so it is the one that could least afford the hole.
const { scalarOnly, freeText } = require('../validators/shape');
const { broadcastGuestRsvp, emitToFlockExcludingBlocked, emitToFlockMembers } = require('../sockets/handlers');
// The ONE authenticated route in this file (POST /:token/join). Everything else
// here is deliberately unauthenticated; that route is deliberately not. The
// token helpers are for the preview's OPTIONAL viewer (see viewerFrom), which
// checks a bearer token by the handshake's own rules rather than a copy.
const {
  authenticate, requireVerified, TOKEN_ALGORITHMS, issuedTokenVersion, currentTokenVersion,
} = require('../middleware/auth');
const {
  getInvisibleUserIds, isBlockedBetween, ROSTER_BLOCK_SQL, ROSTER_BLOCK_REFUSAL,
} = require('../utils/blocks');
// The member-facing venue tally has one implementation and it lives with the
// member vote routes — see broadcastGuestVote there for why a guest vote is
// announced through it rather than emitted from here. VOTE_PLAN_LOCK_SQL is the
// lock a vote switch takes on the plan's row before any vote row; the guest
// vote and a new guest RSVP below take the same one before they write.
const { broadcastGuestVote, VOTE_PLAN_LOCK_SQL } = require('./venues');
const { pushIfOffline } = require('../services/pushHelper');
// The budget door for a guest runs the member door's settle and publication
// (routes/budget.js exports them for exactly this), so there is one of each.
const {
  PRESENT_ANSWERS, settledCeiling, settleIfComplete, answerPayload, emitAnswer,
  pushBudgetSet, answeringPopulation, settleAfterPopulationChange, settledCrowdHolds,
} = require('./budget');
const { reconfirmState, RECONFIRM_GUEST_WRITE_SQL, answeredWindow } = require('../utils/reconfirm');
// Every refusal in this file is read by a stranger with no account, no app and
// no way to ask anyone what happened, so the window it names has to be the real
// one. See utils/retryAfter.js.
const { waitPhrase, refusalBody } = require('../utils/retryAfter');
const { ownAvatar } = require('../utils/ownAvatar');

const router = express.Router();

// ---------------------------------------------------------------------------
// Guest access (NO auth) — the cold-start growth mechanic. Someone invited to
// a flock can see the plan, RSVP, and vote from a link WITHOUT an account.
//
// Security model:
// - The link token is 24 chars of unbiased crypto randomness (~138 bits);
//   knowing a flock id gets you nothing, and links can be revoked by
//   re-generating. Tokens minted before the 2026-08-14 widening are 12 chars
//   (~69 bits) and stay valid — resolveLink is an exact match either way.
// - Guests see the PLAN only: flock name/date/time, host FIRST name, going
//   count, the ROSTER (first names + each person's answer, see the privacy
//   boundary on rosterFor below), venue tallies, and the budget as a COUNT
//   ("3 of 6 answered"). Never messages, anyone's budget amount, emails,
//   phone numbers, user ids, photos or surnames. The group's BANDED budget
//   number crosses only to a guest who has answered the plan, through
//   POST /:token/me, on the terms a member reads it.
// - The preview (GET /:token) reads a bearer token when one is sent, and only
//   to show LESS: a signed-in viewer does not see anyone they have a block
//   with, the way the in-app roster hides them (see viewerFrom and rosterFor).
//   It never requires one and never shows a signed-in viewer more.
// - ONE route here is authenticated: POST /:token/join. Holding the link is
//   how you find the flock; holding an ACCOUNT is how you get into its chat.
//   There is deliberately no unauthenticated write to messages anywhere in
//   this file, and there must never be one: a guest has no age gate, no
//   account and no ban to enforce, so guest posting would put unmoderated UGC
//   on the public surface (Apple Guideline 1.2).
// - Guests are identified by a server-issued UUID (guest_token) returned once
//   at RSVP time; votes require it. Clients never mint their own identity.
// - Every route is rate-limited by the mount in server.js.
// ---------------------------------------------------------------------------

// The alphabet stays look-alike-free (no 0/O/1/I/l) because these tokens get
// read aloud and retyped; log2(55) ≈ 5.78 bits per character.
const LINK_TOKEN_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789'; // gitleaks:allow -- character set for token generation, not a credential
// 24 × log2(55) ≈ 138.8 bits. The floor is 128: this is the app's only
// unauthenticated door and the token is the entire credential. The previous
// generator minted 12 chars (~69 bits) — never walkable through the rate
// limiter, but far under that floor — and those legacy tokens still resolve.
const LINK_TOKEN_LENGTH = 24;
// Accept legacy 12-char tokens (min 8 predates this file) up to the widened
// column (VARCHAR(64), migration 022). One definition for all three routes.
const LINK_TOKEN_PARAM_MIN = 8;
const LINK_TOKEN_PARAM_MAX = 64;

const newLinkToken = () => {
  // Rejection sampling, because `byte % 55` on the full 0..255 range is
  // biased: 256 % 55 = 36, so the first 36 characters of the alphabet would
  // each be 25% more likely than the rest. 220 is the largest multiple of 55
  // that fits in a byte; anything above it is redrawn.
  const usable = 256 - (256 % LINK_TOKEN_ALPHABET.length); // 220
  let t = '';
  while (t.length < LINK_TOKEN_LENGTH) {
    for (const b of crypto.randomBytes(LINK_TOKEN_LENGTH)) {
      if (b >= usable) continue;
      t += LINK_TOKEN_ALPHABET[b % LINK_TOKEN_ALPHABET.length];
      if (t.length === LINK_TOKEN_LENGTH) break;
    }
  }
  return t;
};

// ---------------------------------------------------------------------------
// Round 15 — creating a NEW guest identity is the only unauthenticated INSERT
// in the app, and everything expensive hangs off it:
//
//   - Each new guest may cast one guest vote, and guest votes are NOT
//     display-only: routes/venues.js folds them into the member-facing venue
//     tally and routes/flocks.js counts them as voters. A typical flock has ~5
//     members, and the per-flock guest cap is 50, so anyone holding a share link
//     could mint 50 identities and outvote the actual group 10:1, deciding
//     where they go.
//   - Each new "in" answer pushes the host a notification.
//   - Each one consumes a slot in the 50-guest cap, and hidden rows
//     deliberately still count toward that cap (a takedown must not hand the
//     abuser a fresh slot). The consequence nobody costed: filling all 50 slots
//     with junk is a PERMANENT denial of service on that invite link that no
//     moderator action can reverse — real guests get 409 until the host revokes
//     the link and re-shares a new one.
//
// The general limiter (300/15min per IP) is nowhere near tight enough: 50
// identities is 50 requests. A single script did the whole thing in one burst.
// So new-identity creation gets its own budget, per IP, per flock. Editing an
// existing RSVP is untouched — that path is already gated on holding a
// server-issued UUID and cannot create anything.
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Round 23 — one bounded counter, because the hand-rolled one was neither.
//
// The old newGuestLog maintenance was: "if the map holds more than 5000
// entries, delete the ones that have already EXPIRED". On a one-hour window
// that deletes nothing at all while a flood is in progress — every entry the
// flood just made is fresh — so:
//
//   * the map had no ceiling. Keys are `ip|flockId` and both halves come from
//     the request, so an unauthenticated caller rotating source addresses grew
//     it without bound; and
//   * past 5000 entries EVERY new-guest request paid a full O(n) scan of it
//     before doing anything else, so growing the map was also a way to make
//     each subsequent request more expensive. Measured at 40,000 keys the scan
//     alone dominated the route.
//
// Eviction order is LEAST CONSUMED first, never a clear(). That is the rule
// utils/probeBudget.js states and routes/checkin.js repeats, and the reason is
// the attack itself: a flooder SPENDS their allowance and only then sprays
// fresh keys, so their own entry is the oldest thing in the map and an
// oldest-first policy (or a wholesale clear) deletes precisely the counter they
// wanted gone. Dropping the entries with almost nothing left to remember costs
// an attacker a flood of keys that have each already spent a full window.
//
// Evict down to a low-water mark rather than to the ceiling, for the reason
// probeBudget spells out: stopping exactly at the ceiling means a map held at
// the ceiling sorts itself on every single call.
//
// WHY NOT utils/probeBudget.js: createUserBudget refuses any identity that is
// not a positive integer user id — "a budget denies an identity it cannot pin
// down" is one of its tested invariants — and neither key here is one. Same
// reasoning routes/checkin.js records for its anonymous tap budget.
// ---------------------------------------------------------------------------
function createGuestCounter({ name, limit, windowMs, maxKeys }) {
  const entries = new Map(); // key -> { count, resetAt }
  const lowWater = Math.floor(maxKeys * 0.9);

  function evict(now) {
    for (const [k, v] of entries) { if (now > v.resetAt) entries.delete(k); }
    if (entries.size <= maxKeys) return;
    const byConsumption = [...entries.entries()].sort(
      (a, b) => (a[1].count - b[1].count) || (a[1].resetAt - b[1].resetAt)
    );
    for (const [k] of byConsumption) {
      if (entries.size <= lowWater) break;
      entries.delete(k);
    }
  }

  function allow(key) {
    const k = String(key);
    const now = Date.now();
    let entry = entries.get(k);
    if (!entry || now > entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      entries.set(k, entry);
      // NOTE, because two other caches in this codebase do the opposite: there
      // is deliberately no delete-before-set here. routes/checkin.js's tapCache
      // and utils/places.js's venue cache both evict by AGE, so they have to
      // delete first — a Map keeps an existing key's insertion position, which
      // would make a frequently refreshed entry look permanently old. Nothing
      // here reads insertion order: eviction sorts by CONSUMPTION, and the
      // expiry pass is order-independent. Adding the dance would be a line that
      // implies a rule this counter does not follow.
    }
    if (entry.count >= limit) return false;
    entry.count += 1;
    if (entries.size > maxKeys) evict(now);
    return true;
  }

  // When this key's window ends, in milliseconds. Non-consuming. These are
  // FIXED windows with the reset instant already stored on the entry, so the
  // exact answer was always available and every refusal in this file was
  // guessing at it instead. Returns 0 when nothing is refusing.
  function retryAfterMs(key) {
    const entry = entries.get(String(key));
    if (!entry) return 0;
    const now = Date.now();
    if (now > entry.resetAt || entry.count < limit) return 0;
    return Math.max(1, entry.resetAt - now);
  }

  return { name, allow, retryAfterMs, entries, limit, windowMs, maxKeys };
}

// Was 3. A share link exists for exactly the case that broke it: a group on
// one bar's wifi, or on a carrier's shared address, opening the same link one
// after another, and the fourth of them was told three people had already
// answered "from this connection". Twelve fits a table. Abuse stays bounded
// by the per-plan ledger cap below, the per-row action budget, and the same
// hour window: a flood from one address still cannot fill a plan.
const NEW_GUESTS_PER_IP_PER_FLOCK = 12;
const NEW_GUEST_WINDOW_MS = 60 * 60 * 1000;
const NEW_GUEST_MAX_KEYS = 5000;

// The guest-rsvps ledger cap per flock. Counts EVERY row, hidden included, on
// purpose: hidden rows keep their slot so a takedown cannot be farmed for
// fresh capacity. Named here because two places have to agree on it, the RSVP
// door that enforces it and the GET preview that warns the page before a
// guest types a name into a form whose submit can only 409.
const GUEST_ROWS_CAP = 50;

const newGuestCounter = createGuestCounter({
  name: 'guest-identity',
  limit: NEW_GUESTS_PER_IP_PER_FLOCK,
  windowMs: NEW_GUEST_WINDOW_MS,
  maxKeys: NEW_GUEST_MAX_KEYS,
});
// The Map itself stays exported under its old name: __tests__/unauthSurface.js
// and __tests__/pushRestDelivery.js clear it between cases.
const newGuestLog = newGuestCounter.entries; // "ip|flockId" -> { count, resetAt }

function allowNewGuest(ip, flockId) {
  return newGuestCounter.allow(`${ip}|${flockId}`);
}

function newGuestRetryMs(ip, flockId) {
  return newGuestCounter.retryAfterMs(`${ip}|${flockId}`);
}

// ---------------------------------------------------------------------------
// Round 23 — a ceiling on what ONE guest identity can make the server do.
//
// allowNewGuest bounds how many identities a caller may MINT. Nothing bounded
// what an identity could then do with itself, and both remaining writes are
// amplifiers: each one re-runs the member-facing tally and emits a tailored
// payload into every accepted member's personal room.
//
//   - /vote had no repeat guard at all. Re-posting the same venue took a pool
//     connection, an advisory lock, a DELETE, an INSERT, a tally and a fan-out
//     to every member — for a vote that changed nothing. (That specific case is
//     now a no-op; see the route.)
//   - /rsvp DID guard a repeat, but only a literal one: `changed` compares the
//     name and the status, so alternating `in` / `out` is "changed" every time
//     and announced every time. The general limiter admits thousands of
//     requests per IP per window, and this route needs no account.
//
// 30 an hour is far above an honest guest — arrive, answer, change your mind,
// vote, change your vote — and far below useful as an amplifier.
//
// KEYED ON THE guest_rsvps ROW ID that the lookup returned — never on the
// guest_token the caller sent. Two reasons, and the second was found by
// mutating the first version of this fix rather than by reading it:
//
//   1. The token is caller-supplied, so budgeting on it BEFORE the lookup would
//      let anyone fill this map with invented UUIDs. Waiting for the row bounds
//      the key space by rows that actually exist; an unknown token is refused on
//      its own merits and leaves nothing behind.
//   2. A UUID has more than one spelling. Postgres compares the `uuid` type
//      case-insensitively, so `A1B2…` and `a1b2…` are the SAME row — but they
//      are two different Map keys, and a 36-character hex string can be
//      re-cased about 2^32 ways. Keying on the token would therefore have been
//      defeated exactly the way probeBudget.js records the email limiter being
//      defeated: "by changing the case". The row id has one spelling.
// ---------------------------------------------------------------------------
const GUEST_ACTIONS_PER_HOUR = 30;
const GUEST_ACTION_WINDOW_MS = 60 * 60 * 1000;
const GUEST_ACTION_MAX_KEYS = 20000;

const guestActionCounter = createGuestCounter({
  name: 'guest-action',
  limit: GUEST_ACTIONS_PER_HOUR,
  windowMs: GUEST_ACTION_WINDOW_MS,
  maxKeys: GUEST_ACTION_MAX_KEYS,
});
const guestActionLog = guestActionCounter.entries;

function allowGuestAction(guestRowId) {
  return guestActionCounter.allow(guestRowId);
}

function guestActionRetryMs(guestRowId) {
  return guestActionCounter.retryAfterMs(guestRowId);
}

// A ceiling on what one guest identity can make the server READ, for
// POST /:token/me, which the page asks on every load and which costs about
// eight statements. Wider than the action budget because a reload is not an
// amplifier, and keyed on the row id for the same two reasons the action
// budget is.
const GUEST_READS_PER_HOUR = 120;
const guestReadCounter = createGuestCounter({
  name: 'guest-read',
  limit: GUEST_READS_PER_HOUR,
  windowMs: GUEST_ACTION_WINDOW_MS,
  maxKeys: GUEST_ACTION_MAX_KEYS,
});
function allowGuestRead(guestRowId) {
  return guestReadCounter.allow(guestRowId);
}
function guestReadRetryMs(guestRowId) {
  return guestReadCounter.retryAfterMs(guestRowId);
}

// ---------------------------------------------------------------------------
// A flock that is over is not a live write surface.
//
// resolveLink only asked whether the LINK was revoked, so a share link to a
// cancelled or completed plan still accepted RSVPs and votes — writing rows,
// fanning out to every member and pushing the host "Alice is in!" about a plan
// they had already called off. Reading stays open (GET /:token still answers,
// and the preview carries `status`, which is how the holder finds out the plan
// is off); only the writes are refused.
// ---------------------------------------------------------------------------
const TERMINAL_FLOCK_STATUSES = new Set(['completed', 'cancelled']);
const flockIsOver = (link) => TERMINAL_FLOCK_STATUSES.has(String(link.status || ''));

// Two display names are "the same" for takedown purposes if they differ only by
// case, surrounding space, or runs of whitespace. Deliberately conservative: it
// is a replay guard, not a similarity engine.
function normalizeGuestName(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

// ---------------------------------------------------------------------------
// Is this display name one a moderator has already removed from this flock?
//
// ONE definition, because round 23 found the takedown had two doors and only
// one of them was locked — see the RSVP route. `run` is the query function to
// use, so the insert path can ask inside its transaction (under the same
// advisory lock that serialises the cap check) and the edit path can ask on the
// pool without checking a connection out.
//
// The comparison is normalised on both sides: SQL lowercases, trims and
// collapses whitespace runs in the stored name, normalizeGuestName does the
// same to the candidate. It runs on the SANITIZED name, because freeText's
// customSanitizer has already fired by the time a handler reads req.body — so
// `B<b></b>ob` is compared as `bob` and markup cannot split a removed name past
// the guard the way it once split words past the profanity filter.
//
// A ROW RETIRED ON A JOIN IS NOT A TAKEDOWN. The two joins hide the guest row
// of somebody who just became a member, and hiding was all they wrote, so the
// name they had answered under ("Sam") was refused to every other Sam on the
// plan with this guard's sentence, which reads as a moderation action about
// somebody who did nothing. They stamp retired_at now (migration 098), and a
// moderator's hide clears it, so only a row a moderator hid counts here.
//
// That also frees the name for the person who joined. The old refusal was
// what stopped a new member answering the link again as "Sam" from another
// browser, and it stopped every other Sam with it. This route is anonymous and
// a retired row does not say which account it became, so the two cannot be
// told apart here: a member can be counted again as a guest, as a member
// always could under any other name. The browser that answered first is told
// it joined (JOINED_IN_APP below), so it is not the page that asks for it.
// ---------------------------------------------------------------------------
async function nameIsTakenDown(run, flockId, name) {
  const r = await run(
    `SELECT 1 FROM guest_rsvps
     WHERE flock_id = $1
       AND COALESCE(is_hidden, false) = true
       AND retired_at IS NULL
       AND lower(regexp_replace(btrim(name), '\\s+', ' ', 'g')) = $2
     LIMIT 1`,
    [flockId, normalizeGuestName(name)]
  );
  return r.rows.length > 0;
}

// Did this identity's answer leave because its person joined the plan as a
// member? Asked only once the identity is known to be missing from the
// visible ledger, so the reads that serve the page keep their is_hidden
// filter in the SQL. A yes is its own answer on the page (JOINED_IN_APP)
// rather than "your answer is gone, answer again", which is what the person
// who had just joined used to be told.
const JOINED_IN_APP = {
  code: 'JOINED_IN_APP',
  error: 'You joined this plan in the app, so your answer and the chat are there now.',
};
async function retiredOnJoin(flockId, guestToken) {
  const r = await pool.query(
    `SELECT 1 FROM guest_rsvps
      WHERE guest_token = $1 AND flock_id = $2
        AND is_hidden IS TRUE AND retired_at IS NOT NULL
      LIMIT 1`,
    [guestToken, flockId]
  );
  return r.rows.length > 0;
}

// Is this display name already answering on this plan, visibly? Same
// normalisation as the takedown guard. The guest identity lives in the
// browser's storage (flock_guest_<token>), so the same person on a second
// device, or after clearing Safari, minted a second row under the same name:
// "Maya" twice in the roster and going one too high, for good. Asked inside
// the insert transaction, under the same advisory lock as the cap.
async function nameInUse(run, flockId, name) {
  const r = await run(
    `SELECT 1 FROM guest_rsvps
     WHERE flock_id = $1
       AND COALESCE(is_hidden, false) = false
       AND lower(regexp_replace(btrim(name), '\\s+', ' ', 'g')) = $2
     LIMIT 1`,
    [flockId, normalizeGuestName(name)]
  );
  return r.rows.length > 0;
}

// Resolve a link token to its live flock, or null.
//
// SECURITY-AUDIT-auth.md R2-4 (MEDIUM): `revoked = false` used to be the whole
// liveness test. Nothing else bounded a link in TIME — flockIsOver only catches
// a flock somebody manually marked completed/cancelled, and no code path does
// that on its own — so a token shared into a group chat stayed a working bearer
// credential to accepted membership indefinitely. `expires_at` (migration 028)
// is the deadline that applies when nobody revokes.
//
// An expired link resolves to NULL, which is the SAME answer an invented token
// gets: every caller of this function turns NULL into the not-found response,
// so the surface never tells a holder whether the link is expired, revoked, or
// was never real.
async function resolveLink(token) {
  // creator_id is read for the preview's host line, which a signed-in viewer
  // with a block against the host does not get (GET /:token). It is never put
  // on a response: every route here builds its payload field by field.
  const r = await pool.query(
    `SELECT il.flock_id, f.name, f.event_time, f.venue_name,
            f.status, f.creator_id, u.name AS host_name,
            f.budget_enabled, f.budget_context, f.budget_locked,
            f.reconfirm_opened_at
     FROM flock_invite_links il
     JOIN flocks f ON f.id = il.flock_id
     JOIN users u ON u.id = f.creator_id
     WHERE il.token = $1 AND il.revoked = false
       AND il.expires_at > NOW()`,
    [token]
  );
  return r.rows[0] || null;
}

// The member + guest vote tally this surface shows, grouped by venue name. No
// voter identities are exposed on the guest surface, only counts.
// Round 9: a hidden (taken-down) guest RSVP contributes nothing anywhere, votes
// included, so a moderator action fully removes them from the public surface.
//
// The same weighting members see (routes/venues.js): guest votes for a venue
// count for at most the number of member votes cast on the whole flock. Without
// it the guest page ranked by raw sums, so on a link-driven plan the venue
// leading the guest page was not the venue leading the group's.
//
// AND THE SAME VOTERS. The member-facing tally (collectVoteRows) counts a vote
// only while its author is an accepted member who is not banned, and a guest
// vote only while the RSVP behind it is a visible 'in'. This page counted every
// venue_votes row, a departed or banned member's included, and a guest who had
// since said out, so the link and the app could name different leaders for
// one plan. Both statements carry the member rule, the cap is counted over the
// same rows the tally counts, and a tie breaks toward the venue the members
// picked, as tailorVotes breaks it. An unweighted copy of this tally that
// nothing called is gone, so this page has one tally and it is this one.
async function guestTalliesWeighted(flockId) {
  const [rows, membersCast] = await Promise.all([
    pool.query(
      `SELECT venue_name,
              SUM(CASE WHEN src = 'member' THEN c ELSE 0 END)::int AS member_votes,
              SUM(CASE WHEN src = 'guest' THEN c ELSE 0 END)::int AS guest_votes
         FROM (
           SELECT vv.venue_name, COUNT(*) AS c, 'member' AS src FROM venue_votes vv
             JOIN flock_members fm ON fm.flock_id = vv.flock_id AND fm.user_id = vv.user_id AND fm.status = 'accepted'
             JOIN users u ON u.id = vv.user_id AND u.is_banned IS NOT TRUE
            WHERE vv.flock_id = $1
            GROUP BY vv.venue_name
           UNION ALL
           SELECT gv.venue_name, COUNT(*) AS c, 'guest' AS src FROM guest_votes gv
             JOIN guest_rsvps gr ON gr.id = gv.guest_rsvp_id
            WHERE gv.flock_id = $1 AND COALESCE(gr.is_hidden, false) = false AND gr.status = 'in'
            GROUP BY gv.venue_name
         ) t GROUP BY venue_name`,
      [flockId]
    ),
    pool.query(
      `SELECT COUNT(*)::int AS n FROM venue_votes vv
         JOIN flock_members fm ON fm.flock_id = vv.flock_id AND fm.user_id = vv.user_id AND fm.status = 'accepted'
         JOIN users u ON u.id = vv.user_id AND u.is_banned IS NOT TRUE
        WHERE vv.flock_id = $1`,
      [flockId]
    ),
  ]);
  const cap = Math.max(membersCast.rows[0]?.n || 0, 1);
  return rows.rows
    .map((v) => ({ venue_name: v.venue_name, votes: v.member_votes + Math.min(v.guest_votes, cap), members: v.member_votes }))
    .sort((a, b) => (b.votes - a.votes) || (b.members - a.members))
    .slice(0, 12)
    // The wire shape stays { venue_name, votes }: the member count was only
    // carried for the tie-break.
    .map(({ venue_name, votes }) => ({ venue_name, votes }));
}

// ---------------------------------------------------------------------------
// THE ROSTER — who is going, who is not, and who has not answered.
//
// The preview used to return two integers (`members` and `guests`, summed into
// `going`), which answered "how many" and never "who". The person deciding
// whether to walk across town is deciding about PEOPLE, so the page has to be
// able to name them.
//
// PRIVACY BOUNDARY, decided here because this is an unauthenticated surface and
// no caller can re-decide it:
//
//   WHAT CROSSES: a display FIRST name, one of three answers, and, while the
//   night-of window is open, whether they have said "still in" (a boolean;
//   that answer is the thing the page exists to show that night).
//   WHAT NEVER CROSSES: emails, phone numbers, user ids, guest row ids, guest
//   tokens, profile photos, surnames, reliability scores, join times, or any
//   way to tell a member apart from the account behind them.
//
// First name only is the rule `host` has followed since this route was written
// (`.split(' ')[0]`), applied to everyone else on the plan. It is the same
// amount of identity a group chat shows before you open it, and it is not
// enough to find someone with. A surname plus a plan plus a time is.
//
// `kind` ('member' | 'guest') crosses because the page tells the truth about
// what joining buys: guests answered from a link, members are in the chat. It
// says nothing about the person that the answer does not already say.
//
// HIDDEN ROWS. Every is_hidden filter on this surface is load-bearing: a
// moderator takedown removes a guest from the counts, the tallies and now the
// roster, in the SQL rather than in a forgettable `if`. A roster that listed a
// taken-down name would undo the takedown on the one page the abuser can still
// reach.
//
// BOUNDED. A leaked link must not become a paginated directory, and the payload
// must not grow with the flock, so the list is capped. The cap is deliberately
// above the 50-guest cap this file already enforces.
// ---------------------------------------------------------------------------
const ROSTER_LIMIT = 60;

// The same reduction `host` uses, in one place, with a length cap so a 60-char
// single-token "first name" cannot be used to pad the payload.
function firstNameOnly(name) {
  return String(name || '').trim().split(/\s+/)[0].slice(0, 24);
}

// WHO THE ROSTER LEAVES OUT, which the in-app roster already leaves out
// (GET /api/flocks/:id filters its members by the caller's invisible set):
//
//   - A BANNED ACCOUNT, for every viewer. Every viewer's invisible set in the
//     app carries every banned account, so a ban had taken the name off every
//     member's screen and left it on this page, the one surface with no
//     sign-in at all.
//   - For a SIGNED-IN viewer (see viewerFrom), everyone blocked in either
//     direction with them: `hiddenIds` is getInvisibleUserIds for that viewer.
//
// A stranger holding the link is nobody in particular, so there is no block to
// apply to them, and the page keeps doing its job for them: first names and
// answers, which is what the link was shared to show. Somebody with a block
// who opens the link signed out sees that same stranger's page; nothing here
// can tell them apart from anybody else who was forwarded it.
//
// The counts (`going`, `full`, the night-of totals) are not filtered, exactly
// as the in-app counts are not: a head count is not identity, and two people
// looking at one plan must not read two different sizes for it.
//
// In the SQL, before the LIMIT, like the takedown filter on the guest half, so
// a filtered row can never leave the page one short of the cap.
async function rosterFor(flockId, openedAt = null, hiddenIds = []) {
  const [members, guests] = await Promise.all([
    // flock_members.status is invited | accepted | declined (CHECK constraint,
    // migration 000). accepted IS the yes on this product: every capability and
    // every count in the backend keys on it, and POST /:id/join is what a
    // member taps to say they are coming.
    pool.query(
      `SELECT u.name AS name, fm.status AS status, fm.reconfirmed_at AS reconfirmed_at
       FROM flock_members fm
       JOIN users u ON u.id = fm.user_id
       WHERE fm.flock_id = $1
         AND u.is_banned IS NOT TRUE
         AND NOT (fm.user_id = ANY($3::int[]))
       ORDER BY CASE fm.status WHEN 'accepted' THEN 0 WHEN 'invited' THEN 1 ELSE 2 END, fm.id
       LIMIT $2`,
      [flockId, ROSTER_LIMIT, Array.isArray(hiddenIds) ? hiddenIds : []]
    ),
    pool.query(
      `SELECT name, status, reconfirmed_at
       FROM guest_rsvps
       WHERE flock_id = $1 AND COALESCE(is_hidden, false) = false
       ORDER BY CASE status WHEN 'in' THEN 0 ELSE 1 END, id
       LIMIT $2`,
      [flockId, ROSTER_LIMIT]
    ),
  ]);

  const MEMBER_ANSWER = { accepted: 'in', declined: 'out', invited: 'none' };
  const rows = [
    ...members.rows.map((r) => ({
      name: firstNameOnly(r.name),
      rsvp: MEMBER_ANSWER[r.status] || 'none',
      kind: 'member',
      reconfirmed: answeredWindow(r.reconfirmed_at, openedAt),
    })),
    ...guests.rows.map((r) => ({
      name: firstNameOnly(r.name),
      // guest_rsvps.status is in | out (CHECK constraint). A guest who opened
      // the link and never answered has no row at all, so there is no third
      // state to represent here.
      rsvp: r.status === 'out' ? 'out' : 'in',
      kind: 'guest',
      reconfirmed: answeredWindow(r.reconfirmed_at, openedAt),
    })),
  ].filter((p) => p.name.length > 0);

  // Yes first, then no, then silent, so the page's most useful line is its
  // first one. Ordering is done here rather than in two ORDER BYs because the
  // two lists interleave.
  const RANK = { in: 0, out: 1, none: 2 };
  rows.sort((a, b) => RANK[a.rsvp] - RANK[b.rsvp]);
  return rows.slice(0, ROSTER_LIMIT);
}

// Tell the members a guest answered the link.
//
// Round 14: the old code emitted `guest_rsvp` into the `flock:{id}` room and
// only on first insert. Two holes: (1) nobody is in that room unless they have
// the flock screen open, so the host normally never saw it; (2) a guest
// CHANGING their answer (in -> out) returned early and broadcast nothing, so
// the host's count silently drifted from the truth. Fan-out is in
// sockets/handlers so the "reach the host wherever they are" rule has exactly
// one implementation.
//
// Never throws: the RSVP is already committed, and a broadcast failure must not
// turn a saved RSVP into a 500 the guest will retry.
async function announceGuestRsvp(req, link, { guestId, name, status, isNew }) {
  try {
    const io = req.app.get('io');
    if (!io) return;

    const counts = await pool.query(
      `SELECT
         (SELECT COUNT(*) FROM flock_members WHERE flock_id = $1 AND status = 'accepted')::int AS members,
         (SELECT COUNT(*) FROM guest_rsvps WHERE flock_id = $1 AND status = 'in'
            AND COALESCE(is_hidden, false) = false)::int AS guests`,
      [link.flock_id]
    );
    const guestsGoing = counts.rows[0].guests;
    const going = counts.rows[0].members + guestsGoing;

    await broadcastGuestRsvp(io, link.flock_id, {
      flockId: link.flock_id,
      // Same identity shape the REST roster returns, so a client can reconcile
      // the live event against the list it already rendered.
      guestId: guestEntryId(guestId),
      name,
      status,
      isGuest: true,
      going,
      guestsGoing,
    });

    // An offline host still needs to know somebody answered the link — that is
    // the whole point of sharing it. Only on a NEW yes, so a guest toggling
    // their answer can't be used to hammer the host's notifications.
    if (isNew && status === 'in') {
      const host = await pool.query('SELECT creator_id, name FROM flocks WHERE id = $1', [link.flock_id]);
      if (host.rows.length) {
        // ── THE SAME WINDOW AS EVERY OTHER RSVP, not a fourth notification path.
        //
        // This pushed directly, one notification per guest, and it is the
        // likeliest burst in the whole product: "no account needed" is what the
        // share link is FOR, so a link dropped into a group chat is answered by
        // several people inside a minute, and every one of those pushes shares
        // an apns-collapse-id. Eight of nine are destroyed on the lock screen by
        // the ninth, so the host is interrupted nine times to learn one thing.
        // That is verbatim the defect routes/flocks.js built the RSVP digest to
        // stop, and POST /:token/join below was already moved onto it; the guest
        // half of the same link was left behind.
        //
        // Keyed on the flock id, the same key flocks.js uses, so guests and
        // accounts arriving at one plan share ONE window instead of each
        // keeping their own.
        //
        // joinerId is the namespaced guest id (guest:N) exactly as this push
        // carried it before. It is a non-numeric string, so the digest's block
        // gate reads it as "no actor" and skips the block lookup, which is
        // correct: there is no account behind a guest for anyone to have
        // blocked.
        const { claimRsvpPush } = require('./flocks');
        const firstOfWindow = claimRsvpPush({
          io,
          flockId: link.flock_id,
          hostId: host.rows[0].creator_id,
          flockName: host.rows[0].name,
          joinerName: name,
          joinerId: guestEntryId(guestId),
        });
        if (firstOfWindow) {
          await pushIfOffline(io, host.rows[0].creator_id,
            `${name} is in!`,
            host.rows[0].name,
            { type: 'guest_rsvp', flockId: String(link.flock_id), fromUserId: guestEntryId(guestId) }
          );
        }
      }
    }
  } catch (err) {
    console.error('Guest RSVP broadcast error:', err.message);
  }
}

// THE BUDGET, AS THE LINK SEES IT: coordination only. "3 of 6 answered", the
// three-amount floor, whether it has settled. Never the ceiling on this
// unauthenticated read: the band names nobody, but the page is reachable by
// anyone holding the link, and the group's number is the group's. A guest who
// has answered the plan reads it through POST /:token/me, keyed on their
// server-issued identity, on the terms a member does.
async function guestBudgetSummary(link) {
  if (!link.budget_enabled) return null;
  // Open: three PRESENT member sharers, as the member reader asks. Settled:
  // the crowd it settled over (routes/budget.js, settledCrowdHolds), which is
  // the rule GET /api/budget/:id and POST /:token/me already follow. This read
  // counted present sharers after the settle too, so when a sharer left the
  // plan isReady went from true to false here and a skipper leaving changed
  // nothing. The roster on the same public answer lost that one first name,
  // so anybody holding the link could tell which kind the person who left had
  // been. Leaving deletes no row, so the settled count does not move.
  const [counts, population, settledHolds] = await Promise.all([
    pool.query(
      `SELECT COUNT(*) AS total_submissions,
              COUNT(*) FILTER (WHERE skipped = false AND bm.id IS NOT NULL) AS non_skip_count
         FROM ${PRESENT_ANSWERS} WHERE bs.flock_id = $1`,
      [link.flock_id]
    ),
    answeringPopulation((q, p) => pool.query(q, p), link.flock_id),
    link.budget_locked ? settledCrowdHolds((q, p) => pool.query(q, p), link.flock_id) : null,
  ]);
  const row = (counts.rows && counts.rows[0]) || {};
  return {
    enabled: true,
    context: link.budget_context || null,
    locked: !!link.budget_locked,
    submissionCount: parseInt(row.total_submissions || 0),
    totalMembers: population.total,
    isReady: link.budget_locked ? settledHolds : parseInt(row.non_skip_count || 0) >= 3,
  };
}

// WHO IS LOOKING, WHEN THEY SAY SO. GET /:token is public and stays public:
// the link is the credential. A client that sends its bearer token along is
// saying who is reading, and the answer only ever NARROWS the page (the
// roster and host line below), so a missing, expired, revoked or banned
// token reads as a stranger's view and never as an error. The checks are the
// ones middleware/auth.js makes, through its own helpers: the signature on
// the pinned algorithms, a row that still exists, the current token version,
// and no ban. Returns the viewer's id, or null.
async function viewerFrom(req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null;
  try {
    const decoded = jwt.verify(header.slice('Bearer '.length), process.env.JWT_SECRET, { algorithms: TOKEN_ALGORITHMS });
    const found = await pool.query('SELECT id, is_banned, token_version FROM users WHERE id = $1', [decoded.userId]);
    const row = found.rows[0];
    if (!row || row.is_banned || issuedTokenVersion(decoded) !== currentTokenVersion(row)) return null;
    return row.id;
  } catch (_) {
    return null;
  }
}

// GET /api/guest/:token — the public plan preview
router.get('/:token',
  param('token').trim().isLength({ min: LINK_TOKEN_PARAM_MIN, max: LINK_TOKEN_PARAM_MAX }),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ error: 'Invalid link' });

      const link = await resolveLink(req.params.token);
      if (!link) return res.status(404).json({ error: 'This invite link is no longer active' });

      // A signed-in viewer gets the page the in-app plan would show them: no
      // row for anyone blocked either way, and no host name when the block is
      // with the host (the in-app rule for creator_name, which is blocks only).
      // A failed lookup here fails the request rather than falling back to
      // the unfiltered page. Nobody signed in pays for any of it.
      const viewerId = await viewerFrom(req);
      const [hiddenIds, hostBlocked] = viewerId
        ? await Promise.all([getInvisibleUserIds(viewerId), isBlockedBetween(viewerId, link.creator_id)])
        : [[], false];

      const [tallies, going, people, budget, reconfirm] = await Promise.all([
        guestTalliesWeighted(link.flock_id),
        pool.query(
          `SELECT
             (SELECT COUNT(*) FROM flock_members WHERE flock_id = $1 AND status = 'accepted')::int AS members,
             (SELECT COUNT(*) FROM guest_rsvps WHERE flock_id = $1 AND status = 'in' AND COALESCE(is_hidden, false) = false)::int AS guests,
             (SELECT COUNT(*) FROM guest_rsvps WHERE flock_id = $1)::int AS guest_rows`,
          [link.flock_id]
        ),
        rosterFor(link.flock_id, link.reconfirm_opened_at || null, hiddenIds),
        guestBudgetSummary(link),
        // Only asked once a window has been opened; a plan that has never
        // had one costs nothing here.
        link.reconfirm_opened_at ? reconfirmState((q, p) => pool.query(q, p), link.flock_id) : null,
      ]);

      res.json({
        flock: {
          name: link.name,
          // event_time is the full timestamp; the page formats day + time
          // in the guest's own locale.
          when: link.event_time || null,
          chosenVenue: link.venue_name || null,
          status: link.status,
        },
        // First name only — the host invited these people, but the page is
        // reachable by anyone with the link, so keep it minimal. Empty for a
        // signed-in viewer with a block against the host, which the page
        // already draws as "You're invited" (it treats an empty host as no
        // name to say).
        host: hostBlocked ? '' : firstNameOnly(link.host_name),
        going: going.rows[0].members + going.rows[0].guests,
        // Whether POST /:token/join can still admit a NEW account, asked here
        // so the page does not send a stranger through a whole signup that
        // ends in a 429 it cannot explain. Same count and same ceiling the
        // join route enforces (LINK_JOIN_MEMBER_CAP below), read off the
        // accepted-member figure that was already fetched for `going`, so this
        // costs no extra query.
        //
        // Deliberately a BOOLEAN and not the count or the cap. This is an
        // unauthenticated surface and the roster is already limited to first
        // names; the exact size of a group is not something the link needs to
        // publish, and a client that knew the ceiling could not do anything
        // with it that this flag does not already say.
        //
        // A guest RSVP is NOT capped by this: guests have their own ceiling
        // and their own table, so the answer section below the join band keeps
        // working on a full plan and the page stays free of dead ends.
        full: going.rows[0].members >= LINK_JOIN_MEMBER_CAP,
        // The guest ledger's own ceiling, told to the page for the same reason
        // `full` is: without it the page drew a live name field on a capped
        // plan and the guest learned about the cap from a 409 after typing
        // their name. Counts every row, hidden included, because that is what
        // the RSVP door counts (GUEST_ROWS_CAP above it explains why). A
        // boolean, not the count, for the reason `full` is one.
        guestsFull: going.rows[0].guest_rows >= GUEST_ROWS_CAP,
        // Who those people are, and what each of them said. The exact fields,
        // and the ones deliberately withheld, are on rosterFor above.
        // The roster's `reconfirmed` is a fact about an OPEN window and
        // nothing else: a link to a past plan must not list who said still-in
        // that night, so outside the window every row reads false.
        people: reconfirm && reconfirm.open ? people : people.map((p) => ({ ...p, reconfirmed: false })),
        venues: tallies,
        // The budget as a count (see guestBudgetSummary), or null when the
        // plan is not matching budgets.
        budget,
        // The night-of window while it is open: { open, deadline, count,
        // total }. Null outside it, so the page draws nothing for a plan that
        // is not being asked.
        reconfirm: reconfirm && reconfirm.open ? reconfirm : null,
      });
    } catch (err) {
      console.error('Guest preview error:', err);
      res.status(500).json({ error: 'Could not load this invite' });
    }
  }
);

// POST /api/guest/:token/rsvp — { name, status, guestToken? } -> { guestToken }
// guestToken is the identity the page already holds, or the one it minted for
// its first answer (see A LOST REPLY below), which the new row is keyed on.
router.post('/:token/rsvp',
  [
    param('token').trim().isLength({ min: LINK_TOKEN_PARAM_MIN, max: LINK_TOKEN_PARAM_MAX }),
    // max 60 matches the guest_rsvps.name column cap, so an over-long name is a
    // 400 here instead of a database error.
    // Round 13: this was the only user-writable name field in the app that
    // skipped stripHtml, and it is written WITHOUT authentication then
    // broadcast to every member over the `guest_rsvp` socket event. Sanitize
    // before the length check so markup can't smuggle past the 60-char cap.
    // Round 19 (shape sweep): `name: ["<b>x</b>"]` satisfied isLength, was left
    // untouched by stripHtml AND by rejectIfProfane (both return a non-string
    // unchanged), and then went into a VARCHAR(60) column, out over the
    // `guest_rsvp` socket event to every member, and into the host's push
    // notification title — with its markup and anything the profanity filter
    // exists to stop. It also slipped the takedown replay guard, because
    // normalizeGuestName(["Bob",""]) is "bob," and no longer matches the hidden
    // "bob". Unauthenticated, so this was the cheapest hole in the app.
    freeText(body('name'), 'name').isLength({ min: 1, max: 60 }).withMessage('Tell them who you are'),
    // guest_rsvps.status is VARCHAR(10) with CHECK (status IN ('in','out')).
    // `["in"]` passed isIn by coercion and reached the INSERT as '{in}', which
    // Postgres refused with 23514 — a 500 on an unauthenticated route.
    scalarOnly(body('status'), 'RSVP').isIn(['in', 'out']).withMessage('RSVP must be in or out'),
    // isUUID() accepts a one-element array too, and guest_rsvps.guest_token is
    // a UUID column: '{9d3f...}' is 22P02, i.e. another unauthenticated 500.
    scalarOnly(body('guestToken').optional({ values: 'null' }), 'guest token').isUUID(),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });

      const link = await resolveLink(req.params.token);
      if (!link) return res.status(404).json({ error: 'This invite link is no longer active' });
      if (flockIsOver(link)) {
        return res.status(409).json({ error: 'This plan is no longer taking RSVPs' });
      }

      const { name, status, guestToken } = req.body;

      // Round 9: this is an UNAUTHENTICATED write whose value is broadcast to
      // every member over the socket, so it gets the same profanity screen as
      // every other user-writable text field.
      if (rejectIfProfane(res, name)) return;

      // Returning guest updates their RSVP; new guest gets a fresh identity.
      if (guestToken) {
        const existing = await pool.query(
          // `id` is selected for the per-guest budget below — it is the identity
          // the counter is keyed on, because a uuid has many spellings and a
          // row id has one.
          `SELECT id, name, status, COALESCE(is_hidden, false) AS is_hidden
           FROM guest_rsvps WHERE guest_token = $1 AND flock_id = $2`,
          [guestToken, link.flock_id]
        );
        // Retired because its person joined, not removed: say which, so the
        // page does not tell a new member their answer was taken away. Asked
        // here and again under the lock below, with the same words.
        const refuseHidden = async () => ((await retiredOnJoin(link.flock_id, guestToken))
          ? res.status(403).json(JOINED_IN_APP)
          : res.status(403).json({ error: 'This RSVP was removed and cannot be edited' }));
        if (existing.rows.length && existing.rows[0].is_hidden) {
          return refuseHidden();
        }

        // Round 23 — the takedown had two doors.
        //
        // Round 15 made a removed name stick by refusing to INSERT it again,
        // because dropping your guest_token and re-RSVPing was a one-request
        // bypass. The guard went on the creation path only, and this is the
        // other one: a guest holding ANY live token for this flock could simply
        // RENAME their existing row to the removed name. Same column, same
        // broadcast to every member, and the row is not hidden so no read
        // filters it. The per-IP allowance is NEW_GUESTS_PER_IP_PER_FLOCK an
        // hour (12, not the 3 this line claimed), so the
        // same person who was moderated usually still holds one.
        //
        // Checked on every edit rather than only when the name changes: the
        // sanitizer means `B<b></b>ob` and `Bob` are the same submitted value,
        // and "did it change" is not the question a takedown asks.
        if (existing.rows.length) {
          // Only now — the row is confirmed, so the budget's key space is
          // bounded by rows that exist rather than by tokens a caller invented.
          if (!allowGuestAction(existing.rows[0].id)) {
            // GUEST_ACTIONS_PER_HOUR over a fixed hour. "Try again later" left
            // the guest to guess how much later, and the honest answer is
            // already sitting on the counter entry.
            const ms = guestActionRetryMs(existing.rows[0].id);
            return res.status(429).json(refusalBody(res, ms,
              `You have changed this RSVP a lot in the last hour. You can change it again ${waitPhrase(ms)}.`));
          }
          if (await nameIsTakenDown((q, p) => pool.query(q, p), link.flock_id, name)) {
            return res.status(403).json({ error: 'That name cannot be used on this flock. Try a different one.' });
          }
          // The duplicate-name guard had the same two doors the takedown guard
          // did, and only the create one was locked: a guest could rename into
          // a name already on the roster, deliberately, and both would show.
          // Same question, same definition, same sentence the create path uses.
          if (existing.rows[0].name !== name
              && await nameInUse((q, p) => pool.query(q, p), link.flock_id, name)) {
            return res.status(409).json({
              error: 'Someone already answered as that name. Open the link on the device you used, or add a last initial.',
              nameTaken: true,
            });
          }
        }

        // A guest editing their answer is now broadcast (it wasn't before, which
        // is how a host's count silently drifted). That makes an UNAUTHENTICATED
        // route a fan-out amplifier, so a re-POST of the SAME answer — the
        // cheapest thing to script against a link — announces nothing. That
        // guard is necessary and not sufficient: alternating `in` / `out` is
        // "changed" every time, which is what the per-guest budget above bounds.
        //
        // THE WRITE HOLDS THE PLAN'S ROW, AND READS THE ANSWER IT REPLACES
        // UNDER IT. A guest's status is part of the budget: a present guest's
        // amount is in the minimum, and their answer counts toward "everyone
        // has answered" (routes/budget.js PRESENT_ANSWERS). The settle reads
        // those in separate statements, and under Read Committed each takes
        // its own snapshot, so an edit that took no lock could commit between
        // two of them. A guest who had answered $10 and said out, coming back
        // in while the last member's $100 settled it, was out of the minimum
        // and in the count: four of four answered, $100 published and locked,
        // over a person who could not pay it. The settles hold the plan's row
        // FOR UPDATE; this takes its key share first (VOTE_PLAN_LOCK_SQL,
        // which the new-guest insert below already takes, so a new guest
        // never landed inside a settle either), and the edit lands wholly
        // before a settle or wholly after it. The plan's row and then the
        // guest's own is the order every guest write in this file takes.
        //
        // The answer being replaced is read again once the row is held.
        // `existing` was read on the pool before any of this, and another of
        // this guest's requests can have committed since: what the edit is
        // announced as, whether it moves the vote tallies, and whether it is
        // an in guest saying out that a budget was waiting on, are all
        // decided by what the write actually replaced. A row hidden since
        // (a moderator, or its person joining) is refused the way the check
        // above refuses it. The write used to find nothing to update and fall
        // through to the new-guest path, which, for a row retired on a join,
        // minted a second identity under the same name.
        let prior = null;
        let upd = null;
        let hiddenSince = false;
        if (existing.rows.length) {
          const client = await pool.connect();
          try {
            await client.query('BEGIN');
            await client.query(VOTE_PLAN_LOCK_SQL, [link.flock_id]);
            const locked = await client.query(
              `SELECT id, name, status, COALESCE(is_hidden, false) AS is_hidden
               FROM guest_rsvps WHERE guest_token = $1 AND flock_id = $2 FOR NO KEY UPDATE`,
              [guestToken, link.flock_id]
            );
            prior = locked.rows[0] || null;
            if (!prior || prior.is_hidden) {
              hiddenSince = !!prior;
              await client.query('ROLLBACK');
            } else {
              upd = await client.query(
                /* $2 IS CAST IN BOTH PLACES, and it has to be. Assigned bare
                   into a VARCHAR(10) column and compared as ::text in the
                   same statement, Postgres cannot settle on one type for it
                   and refuses the whole UPDATE with "inconsistent types
                   deduced for parameter $2". That is a 500 on the only path a
                   returning guest has, so a guest could answer once and never
                   change their mind, rename, or come back: the first answer
                   takes the INSERT path below, which carries no CASE and was
                   never affected. The cast that broke it arrived with the
                   night-of reconfirm window. The test beside this runs the
                   statement against a real database rather than reading it. */
                `UPDATE guest_rsvps SET name = $1, status = $2::text, updated_at = NOW(),
                        reconfirmed_at = CASE WHEN $2::text = 'in' AND status = 'in' THEN reconfirmed_at ELSE NULL END
                 WHERE guest_token = $3 AND flock_id = $4 AND COALESCE(is_hidden, false) = false
                 RETURNING id, guest_token,
                           (SELECT gv.venue_name FROM guest_votes gv WHERE gv.guest_rsvp_id = guest_rsvps.id
                             ORDER BY gv.created_at DESC LIMIT 1) AS voted_venue`,
                [name, status, guestToken, link.flock_id]
              );
              await client.query('COMMIT');
            }
          } catch (txErr) {
            await client.query('ROLLBACK').catch(() => {});
            throw txErr;
          } finally {
            client.release();
          }
        }
        if (hiddenSince) return refuseHidden();
        const changed = !prior || prior.name !== name || prior.status !== status;
        if (upd && upd.rows.length) {
          if (changed) {
            await announceGuestRsvp(req, link, { guestId: upd.rows[0].id, name, status, isNew: false });
          }
          // A guest's vote counts only while they are in (both tallies read
          // gr.status = 'in'), so a guest with a vote who changes their answer
          // moves the standings. The members hear it the way they hear a guest
          // vote, with the re-tallied new_vote, rather than keeping a leader
          // the link has already stopped showing. Never throws.
          if (prior && prior.status !== status && upd.rows[0].voted_venue) {
            await broadcastGuestVote(req.app.get('io'), link.flock_id, upd.rows[0].voted_venue);
          }
          // "Everyone has answered" is a comparison against the population,
          // and an 'in' guest saying out shrinks it: three members may have
          // answered a budget that was waiting on exactly this person. The
          // same settle, under the same lock, publishing the same way, or
          // nothing (routes/budget.js). Never throws. It runs after the
          // COMMIT, in a transaction of its own: turning the key share held
          // above into the row lock a settle takes would deadlock against
          // another guest's edit holding a key share of its own.
          if (prior && prior.status === 'in' && status === 'out') {
            await settleAfterPopulationChange(req.app.get('io'), link.flock_id);
          }
          return res.json({ guestToken: upd.rows[0].guest_token, status });
        }
      }

      // Everything below creates a NEW guest identity. See allowNewGuest above
      // for why that is the expensive operation on this route and the edit path
      // is not.
      if (!allowNewGuest(req.ip, link.flock_id)) {
        // NEW_GUEST_WINDOW_MS is an hour, and "later" was doing the work of
        // saying so. Nobody guesses an hour from "later".
        const ms = newGuestRetryMs(req.ip, link.flock_id);
        return res.status(429).json(refusalBody(res, ms,
          `${NEW_GUESTS_PER_IP_PER_FLOCK} people have already RSVPed to this plan from this connection in the last hour. You can add another name ${waitPhrase(ms)}.`));
      }

      // Cap guests per flock so a leaked link can't flood a plan. Hidden rows
      // still count toward the cap: a takedown must not free up a slot.
      //
      // Round 10: the count and the insert were separate statements on an
      // UNAUTHENTICATED route, so concurrent requests all read the same
      // under-cap number and every one of them landed. Both now run in one
      // transaction behind a per-flock advisory lock, which serializes
      // concurrent RSVPs on the same link.
      const client = await pool.connect();
      let ins;
      let blockedByTakedown = false;
      let nameTaken = false;
      let planOver = false;
      // The identity the page minted for this answer, when it sent one that no
      // row on this plan holds yet (the returning-guest path above found none).
      let pageToken = guestToken || null;
      let replay = null;
      try {
        await client.query('BEGIN');
        await client.query("SELECT pg_advisory_xact_lock(hashtext('guest_rsvp:' || $1::text))", [String(link.flock_id)]);

        // A LOST REPLY IS NOT A SECOND PERSON. The guest token used to be
        // minted here and handed back only in the 201, so an answer that
        // committed on a connection that dropped before the reply left a row
        // the browser held no key to. Tapping again carried no identity, the
        // name was taken by the row just written, and the guest was told to
        // open the link on the device they used, on that device; the orphaned
        // "in" stayed on the roster and in the budget's count for good. The page
        // now mints the identity, keeps it until an answer comes back, and
        // sends it with the first answer (website/GuestInvite.js), and the row
        // is keyed on it. A retry after the first one committed finds the row
        // on the returning-guest path above; one that raced it here, waiting on
        // this lock, finds it now and gets the same answer. A token another
        // plan's row already holds is not reused: the row gets its own.
        if (pageToken) {
          const held = await client.query(
            `SELECT id, flock_id, guest_token, status, COALESCE(is_hidden, false) AS is_hidden
               FROM guest_rsvps WHERE guest_token = $1`,
            [pageToken]
          );
          const row = held.rows[0];
          if (row && row.flock_id === link.flock_id) replay = row;
          else if (row) pageToken = null;
        }
        if (replay) {
          // Answered the way the returning-guest path answers this row.
          await client.query('ROLLBACK');
          if (replay.is_hidden) {
            if (await retiredOnJoin(link.flock_id, replay.guest_token)) return res.status(403).json(JOINED_IN_APP);
            return res.status(403).json({ error: 'This RSVP was removed and cannot be edited' });
          }
          return res.json({ guestToken: replay.guest_token, status: replay.status });
        }
        // THEN THE PLAN'S ROW, the order the vote below takes: this route's
        // own lock, the plan's key share, then the row it writes. The insert's
        // foreign key takes the same key share, but only once the row has been
        // written, so a plan deleted while the insert waited for it left the
        // new row pointing at nothing. Postgres refused it (23503) and the
        // guest was told "Could not save your RSVP" by a 500. Taken here
        // instead, a plan deleted first leaves no row to lock, the insert
        // below finds no open plan and writes nothing, and the answer is the
        // 409 a closed plan gets. A key share conflicts only with the
        // FOR UPDATE the deletes, joins, bills and budget settles take, and
        // none of those takes guest_rsvp:, so whichever reaches the plan's
        // row first finishes while the other waits holding nothing it needs.
        await client.query(VOTE_PLAN_LOCK_SQL, [link.flock_id]);

        const count = await client.query('SELECT COUNT(*)::int AS n FROM guest_rsvps WHERE flock_id = $1', [link.flock_id]);
        if (count.rows[0].n >= GUEST_ROWS_CAP) {
          await client.query('ROLLBACK');
          // 409, NOT 429. This is a capacity cap on the plan, not a rate on the
          // caller: hidden rows count toward it deliberately, nothing ages out
          // of it, and the header of this file says so in terms ("a PERMANENT
          // denial of service on that invite link that no moderator action can
          // reverse"). A 429 tells the guest to wait, and waiting never helps.
          // It is the host who has to act, so the sentence says which host.
          return res.status(409).json({
            error: 'This plan already has as many guests as it can take. Ask whoever sent the link to add you in the app.',
            guestCapReached: true,
          });
        }

        // Round 15 — make a takedown STICK.
        //
        // Hiding a guest RSVP was a one-request bypass: the 403 above only
        // guards the path where the guest presents their original guestToken,
        // and nothing forces them to. Dropping the token fell straight through
        // to this INSERT, minting a fresh row with a fresh guest_token and the
        // SAME abusive display name — which is then broadcast live to every
        // member of the flock again. The name is the reported content here, so
        // a moderator who removed it had removed nothing.
        //
        // Profanity screening does not cover this: the names that get reported
        // are targeted at a person, not obscene, and pass the filter cleanly.
        //
        // Round 23: the same question the EDIT path now asks, from the same
        // definition, so the two doors cannot be locked differently.
        const revoked = await nameIsTakenDown((q, p) => client.query(q, p), link.flock_id, name);
        const taken = !revoked && await nameInUse((q, p) => client.query(q, p), link.flock_id, name);
        if (revoked) {
          blockedByTakedown = true;
          await client.query('ROLLBACK');
        } else if (taken) {
          nameTaken = true;
          await client.query('ROLLBACK');
        } else {
          // WRITTEN ONLY WHILE THE PLAN IS OPEN. flockIsOver read the plan
          // on the pool a moment ago; a cancel landing since then would seat
          // a guest on a finished plan, and announce them to the roster. The
          // write reads the status in the same statement, so it decides for
          // itself; nothing written is the same 409 the check gives.
          // Keyed on the page's identity when it sent one (see A LOST REPLY
          // above), and on a fresh one otherwise, as it always was.
          ins = await client.query(
            `INSERT INTO guest_rsvps (flock_id, name, status, guest_token)
             SELECT $1::int, $2::text, $3::text, COALESCE($4::uuid, gen_random_uuid())
              WHERE EXISTS (SELECT 1 FROM flocks WHERE id = $1::int AND status NOT IN ('completed', 'cancelled'))
             RETURNING id, guest_token, COALESCE(is_hidden, false) AS is_hidden`,
            [link.flock_id, name, status, pageToken]
          );
          if (ins.rows.length === 0) {
            planOver = true;
            await client.query('ROLLBACK');
          } else {
            await client.query('COMMIT');
          }
        }
      } catch (txErr) {
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }

      if (planOver) {
        return res.status(409).json({ error: 'This plan is no longer taking RSVPs' });
      }

      // Deliberately vague, and the same shape as any other refusal: a
      // moderated-off guest learns that this name will not go through, not that
      // a moderator acted on them specifically.
      if (nameTaken) {
        return res.status(409).json({
          // The code lets the page tell this apart from a closed plan (the
          // other 409 on this route) and look for an identity it already
          // holds for the name under an older link (website/GuestInvite.js).
          code: 'NAME_TAKEN',
          error: 'Someone already answered as that name. Open the link on the device you used, or add a last initial.',
          nameTaken: true,
        });
      }
      if (blockedByTakedown) {
        return res.status(403).json({ error: 'That name cannot be used on this flock. Try a different one.' });
      }

      // THE ANSWER GOES FIRST. The row has committed, and the reply is what
      // carries its identity to the page. Announcing it (a count, the fan-out,
      // the host lookup and, for a new yes, a push with its own eight-second
      // deadline) used to run before the reply, which held the one copy of the
      // guest token back behind work the guest has no part in and widened the
      // window in which a dropped connection lost it.
      res.status(201).json({ guestToken: ins.rows[0].guest_token, status });

      // Let members see the RSVP land in real time. Hidden rows are never
      // broadcast (a default-false column means this is normally true).
      // Never throws.
      if (!ins.rows[0].is_hidden) {
        await announceGuestRsvp(req, link, { guestId: ins.rows[0].id, name, status, isNew: true });
      }
    } catch (err) {
      console.error('Guest RSVP error:', err);
      if (!res.headersSent) res.status(500).json({ error: 'Could not save your RSVP' });
    }
  }
);

// POST /api/guest/:token/vote — { guestToken, venueName } -> updated tallies
router.post('/:token/vote',
  [
    param('token').trim().isLength({ min: LINK_TOKEN_PARAM_MIN, max: LINK_TOKEN_PARAM_MAX }),
    scalarOnly(body('guestToken'), 'guest token').isUUID().withMessage('RSVP first, then vote'),
    // venueName is compared against three tables and then written to a
    // VARCHAR(255); as an array it reached all four as a Postgres array literal.
    scalarOnly(body('venueName'), 'venue').trim().isLength({ min: 1, max: 255 }).withMessage('Pick a venue'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });

      const link = await resolveLink(req.params.token);
      if (!link) return res.status(404).json({ error: 'This invite link is no longer active' });
      if (flockIsOver(link)) {
        return res.status(409).json({ error: 'This plan is no longer taking votes' });
      }

      const { guestToken, venueName } = req.body;

      const guest = await pool.query(
        `SELECT id, status FROM guest_rsvps
         WHERE guest_token = $1 AND flock_id = $2 AND COALESCE(is_hidden, false) = false`,
        [guestToken, link.flock_id]
      );
      if (!guest.rows.length) return res.status(403).json({ error: 'RSVP first, then vote' });
      const guestId = guest.rows[0].id;
      // A VOTE IS FOR SOMEBODY WHO IS GOING. A member who declines cannot vote
      // (routes/venues.js reads accepted members only), and a guest who said
      // out used to vote anyway and be counted on both tallies, so the people
      // not coming could pick where the people coming went. Both tallies now
      // count a guest's vote only while their answer is 'in', and this refuses
      // the write in the budget route's words and code, so the page can say
      // why rather than report a vote that counts for nothing.
      if (guest.rows[0].status !== 'in') {
        return res.status(409).json({
          code: 'NOT_IN',
          error: "Say you're in first. The vote only counts people who are going.",
        });
      }

      // Round 23: budget the identity, now that the database has confirmed it
      // and named it. Before the confirmation the key would be a caller-invented
      // UUID; after it, the key space is bounded by rows that exist and the key
      // itself has exactly one spelling. Nothing below this line is free — the
      // tally and the per-member fan-out are the expensive part of this route,
      // and this is an UNAUTHENTICATED caller.
      if (!allowGuestAction(guestId)) {
        const ms = guestActionRetryMs(guestId);
        return res.status(429).json(refusalBody(res, ms,
          `You have voted a lot in the last hour. You can vote again ${waitPhrase(ms)}.`));
      }

      // Guests vote on venues the group is already considering — they can't
      // introduce new venues from outside the flock.
      const known = await pool.query(
        `SELECT 1 FROM venue_votes WHERE flock_id = $1 AND venue_name = $2
         UNION SELECT 1 FROM guest_votes WHERE flock_id = $1 AND venue_name = $2
         UNION SELECT 1 FROM flocks WHERE id = $1 AND venue_name = $2 LIMIT 1`,
        [link.flock_id, venueName]
      );
      if (!known.rows.length) return res.status(400).json({ error: 'That venue is not in this flock' });

      // One vote per guest per flock — the same model member voting follows in
      // routes/venues.js. Round 11: this was an INSERT ... DO NOTHING that
      // never cleared the guest's previous pick, so a single guest could vote
      // for every venue in the flock one after another and inflate all of them.
      // Delete-then-insert under a per-guest advisory lock, so two taps racing
      // each other can't both land (guest.rsvp id, not the flock: guests on the
      // same link vote independently).
      // ---------------------------------------------------------------------
      // Round 23: a vote that changes nothing does nothing.
      //
      // The RSVP route has refused to announce an unchanged answer since round
      // 14, and said why: an unauthenticated route that fans out to every
      // member is an amplifier, and re-posting the same value is the cheapest
      // thing to script against a share link. This route had no equivalent, so
      // one guest token could spend the general limiter's whole allowance on
      // pool checkouts, advisory locks, paired writes, two tally queries and an
      // N-member socket fan-out, all to re-assert a vote already on record.
      //
      // Asked as one cheap counting query rather than by reading the row back:
      // the no-op is only correct when this venue is the guest's ONLY vote, so
      // the answer needed is "how many, and how many of them are this one".
      // A stale extra row (there should never be one — the write below is a
      // delete-then-insert) therefore falls through to the normal path and gets
      // cleaned up, rather than being mistaken for a no-op.
      // ---------------------------------------------------------------------
      const current = await pool.query(
        `SELECT COUNT(*)::int AS n,
                COUNT(*) FILTER (WHERE venue_name = $3)::int AS same
         FROM guest_votes WHERE flock_id = $1 AND guest_rsvp_id = $2`,
        [link.flock_id, guestId, venueName]
      );
      const cur = current.rows[0];
      const unchanged = !!cur && cur.n === 1 && cur.same === 1;
      let planOver = false;

      if (!unchanged) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await client.query("SELECT pg_advisory_xact_lock(hashtext('guest_vote:' || $1::text))", [String(guestId)]);
          // THEN THE PLAN'S ROW, BEFORE ANY VOTE ROW, the order the member
          // votes take (routes/venues.js VOTE_PLAN_LOCK_SQL has why). A plan
          // delete locks the plan's row and then cascades through its guest
          // votes. This switch deleted the guest's old vote first and reached
          // the plan's row only through the new vote's foreign key, so each
          // held what the other needed next, and Postgres failed whichever had
          // waited longer with a deadlock, which could be the host's delete. A
          // plan deleted while this waits leaves no row, and the insert below
          // then writes nothing and is answered as a closed plan.
          await client.query(VOTE_PLAN_LOCK_SQL, [link.flock_id]);
          await client.query(
            'DELETE FROM guest_votes WHERE flock_id = $1 AND guest_rsvp_id = $2 AND venue_name <> $3',
            [link.flock_id, guestId, venueName]
          );
          // WRITTEN ONLY WHILE THE PLAN IS OPEN, like the RSVP above: the
          // check ran on the pool, the write reads the status itself. Nothing
          // written is read back, because a twin of this vote landing first
          // (ON CONFLICT) writes nothing too and is not a closed plan.
          const voted = await client.query(
            `INSERT INTO guest_votes (flock_id, guest_rsvp_id, venue_name)
             SELECT $1::int, $2::int, $3::text
              WHERE EXISTS (SELECT 1 FROM flocks WHERE id = $1::int AND status NOT IN ('completed', 'cancelled'))
             ON CONFLICT (flock_id, guest_rsvp_id, venue_name) DO NOTHING`,
            [link.flock_id, guestId, venueName]
          );
          if (voted.rowCount === 0) {
            const now = await client.query('SELECT status FROM flocks WHERE id = $1', [link.flock_id]);
            const st = now.rows[0] && now.rows[0].status;
            if (!now.rows[0] || st === 'completed' || st === 'cancelled') {
              // The DELETE above goes back with it: a closed plan keeps the
              // vote the guest had.
              planOver = true;
              await client.query('ROLLBACK');
            } else {
              await client.query('COMMIT');
            }
          } else {
            await client.query('COMMIT');
          }
        } catch (txErr) {
          await client.query('ROLLBACK').catch(() => {});
          throw txErr;
        } finally {
          client.release();
        }
      }

      if (planOver) {
        return res.status(409).json({ error: 'This plan is no longer taking votes' });
      }

      const venues = await guestTalliesWeighted(link.flock_id);

      // The GUEST gets counts only (guestTalliesWeighted) — no voter identities ever
      // cross onto the public link surface. The MEMBERS get the same `new_vote`
      // payload a member vote produces, fanned out to their personal rooms, so
      // a guest answering the link reaches them wherever they are in the app
      // and their tally arrives complete rather than needing a refetch. One
      // implementation of that tally, in the file that owns it — see
      // broadcastGuestVote in routes/venues.js.
      //
      // Not for a no-op: the members' tally is byte-for-byte what they already
      // hold, so the only thing the fan-out would carry is load.
      if (!unchanged) {
        await broadcastGuestVote(req.app.get('io'), link.flock_id, venueName);
      }

      // The guest still gets the live tally back either way — their client asked
      // what the standings are, and "you already voted for this" is not an error.
      res.status(201).json({ venues });
    } catch (err) {
      console.error('Guest vote error:', err);
      res.status(500).json({ error: 'Could not save your vote' });
    }
  }
);

// ---------------------------------------------------------------------------
// POST /api/guest/:token/budget — { guestToken, amount | skipped } -> the same
// aggregate a member's answer returns.
//
// THE BUDGET ASK, SENT AS A LINK. The anonymous ceiling is the one part of
// planning that is WORSE in a group chat than in Flock, because in the chat it
// has to be said out loud, and it is the part a person can do from this page
// with no account. A guest's number goes into the same pipe as a member's:
// the same MIN, the same three-amount floor, the same one-time settle
// (routes/budget.js settleIfComplete, run here after this route's own upsert)
// and the same publication to the room. Nothing about the number is different
// because of who typed it.
//
// WHAT IS DIFFERENT IS WHO MAY TYPE IT. A member's row is present while their
// membership is; a guest's row is present while they are a visible 'in' RSVP
// (PRESENT_ANSWERS, guest arm; the crowd, MEMBER_SUBMISSIONS, stays accounts
// only). So, in the order they refuse:
//   403  no RSVP under that token, or a hidden one     (RSVP first)
//   409  the RSVP says out: a number from someone not going must not cap the
//        people who are
//   429  GUEST_ACTIONS_PER_HOUR, keyed on the row id like every guest write
//   409  the plan is over, or the budget has settled   (same words as /submit)
// The individual amount never leaves the server on any path. This route
// answers with the aggregate; POST /:token/me answers a guest their OWN row
// and nothing of anyone else's.
// ---------------------------------------------------------------------------
router.post('/:token/budget',
  [
    param('token').trim().isLength({ min: LINK_TOKEN_PARAM_MIN, max: LINK_TOKEN_PARAM_MAX }),
    scalarOnly(body('guestToken'), 'guest token').isUUID().withMessage('RSVP first, then answer the budget'),
    // The same two validators POST /api/budget/:id/submit carries, for the same
    // two reasons (an array amount reaching DECIMAL as '{50}'; the string
    // 'false' read as a skip). See routes/budget.js.
    scalarOnly(body('amount').optional({ checkFalsy: true }), 'amount')
      .isFloat({ min: 0.01, max: 10000 }).withMessage('Amount must be between $0.01 and $10,000'),
    scalarOnly(body('skipped').optional({ values: 'null' }), 'skip flag').isBoolean().toBoolean(),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });

      const link = await resolveLink(req.params.token);
      if (!link) return res.status(404).json({ error: 'This invite link is no longer active' });
      if (flockIsOver(link)) {
        return res.status(409).json({ error: 'This plan is no longer taking answers' });
      }

      const { guestToken, amount, skipped } = req.body;
      if (!skipped && (!amount || amount <= 0)) {
        return res.status(400).json({ error: 'Amount is required when not skipping' });
      }

      const guest = await pool.query(
        `SELECT id, status FROM guest_rsvps
         WHERE guest_token = $1 AND flock_id = $2 AND COALESCE(is_hidden, false) = false`,
        [guestToken, link.flock_id]
      );
      if (!guest.rows.length) return res.status(403).json({ error: 'RSVP first, then answer the budget' });
      const guestId = guest.rows[0].id;
      if (guest.rows[0].status !== 'in') {
        return res.status(409).json({
          code: 'NOT_IN',
          error: "Say you're in first. The budget only counts people who are going.",
        });
      }
      // Budget the identity now that the database has confirmed it and named
      // it, like the vote route: the settle and the fan-out below are the
      // expensive part, and this is an unauthenticated caller.
      if (!allowGuestAction(guestId)) {
        const ms = guestActionRetryMs(guestId);
        return res.status(429).json(refusalBody(res, ms,
          `You have changed this a lot in the last hour. You can change it again ${waitPhrase(ms)}.`));
      }

      const client = await pool.connect();
      let settled;
      try {
        await client.query('BEGIN');
        // Same gate, same statement, same order as the member door: the flock
        // row is held FOR UPDATE so exactly one answer can settle the budget.
        const flockCheck = await client.query(
          'SELECT budget_enabled, budget_locked, status FROM flocks WHERE id = $1 FOR UPDATE',
          [link.flock_id]
        );
        const f = flockCheck.rows[0];
        if (!f) {
          await client.query('ROLLBACK');
          return res.status(404).json({ error: 'This invite link is no longer active' });
        }
        if (f.status === 'completed' || f.status === 'cancelled') {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'This plan is no longer taking answers', code: 'FLOCK_CLOSED' });
        }
        if (!f.budget_enabled) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'This plan is not matching budgets' });
        }
        if (f.budget_locked) {
          await client.query('ROLLBACK');
          // Refused in words, not silently excluded: routes/budget.js says why
          // a late number below the published cap is turned away.
          return res.status(409).json({ error: 'The group budget is already set', code: 'BUDGET_LOCKED' });
        }
        await client.query(
          `INSERT INTO budget_submissions (flock_id, guest_rsvp_id, amount, skipped, updated_at)
           VALUES ($1, $2, $3, $4, NOW())
           ON CONFLICT (flock_id, guest_rsvp_id) DO UPDATE
           SET amount = $3, skipped = $4, updated_at = NOW()`,
          [link.flock_id, guestId, skipped ? null : amount, !!skipped]
        );
        settled = await settleIfComplete(client, link.flock_id);
        await client.query('COMMIT');
      } catch (txErr) {
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }

      const payload = answerPayload(settled);
      const io = req.app.get('io');
      // The room's copy carries the member count (see emitAnswer); this
      // guest's own reply does not.
      await emitAnswer(io, link.flock_id, payload, settled.memberCount);
      res.json({ submitted: true, ...payload, userSubmitted: true });
      // A guest has no account to leave out of the fan-out: every accepted
      // member hears "Budget set!" on the answer that settled it.
      await pushBudgetSet(io, link.flock_id, payload.ceiling, null);
    } catch (err) {
      console.error('Guest budget error:', err);
      if (!res.headersSent) res.status(500).json({ error: 'Could not save your budget' });
    }
  }
);

// ---------------------------------------------------------------------------
// POST /api/guest/:token/me — { guestToken } -> this guest's own state.
//
// A POST that reads, because the guest token is a bearer credential and does
// not go in a URL (never a query string: server logs, browser history, the
// Referer header). It answers the two things a guest cannot get from the
// public preview: their OWN budget row (theirs to see; nobody else's ever
// crosses here), and, once the budget has settled, the group's banded number,
// on the terms a member reads it: locked, over a crowd of three member
// sharers, and only for a guest who is a visible 'in' answer on the plan. A
// stranger with the link has no token to present, so the band never reaches
// them.
// ---------------------------------------------------------------------------
router.post('/:token/me',
  [
    param('token').trim().isLength({ min: LINK_TOKEN_PARAM_MIN, max: LINK_TOKEN_PARAM_MAX }),
    scalarOnly(body('guestToken'), 'guest token').isUUID(),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });
      const link = await resolveLink(req.params.token);
      if (!link) return res.status(404).json({ error: 'This invite link is no longer active' });

      const guest = await pool.query(
        `SELECT id, name, status, reconfirmed_at FROM guest_rsvps
         WHERE guest_token = $1 AND flock_id = $2 AND COALESCE(is_hidden, false) = false`,
        [req.body.guestToken, link.flock_id]
      );
      if (!guest.rows.length) {
        // Still a 403, so a page from before this answer drops the identity
        // the way it always has; the code lets a current page say why.
        if (await retiredOnJoin(link.flock_id, req.body.guestToken)) {
          return res.status(403).json(JOINED_IN_APP);
        }
        return res.status(403).json({ error: 'RSVP first' });
      }
      const g = guest.rows[0];
      if (!allowGuestRead(g.id)) {
        const ms = guestReadRetryMs(g.id);
        return res.status(429).json(refusalBody(res, ms, `Reloading a lot. Try again ${waitPhrase(ms)}.`));
      }

      let budget = null;
      if (link.budget_enabled) {
        // Count FIRST, then the cached ceiling, for the reason GET
        // /api/budget/:flockId gives: the reveal decision is made from this
        // count, and a >= 3 count must only ever be paired with a ceiling at
        // least as new as the state it counted.
        //
        // ONE STATEMENT, ONE SNAPSHOT for the open budget's counts and the
        // lock. A settled budget then asks its own crowd in a second
        // statement, which is safe to read apart: that count does not move
        // when somebody leaves, and a reset that lands between the two makes
        // it read zero, which withholds.
        const counts = await pool.query(
          `SELECT COUNT(*) AS total_submissions,
                  COUNT(*) FILTER (WHERE skipped = false AND bm.id IS NOT NULL) AS non_skip_count,
                  (SELECT budget_locked FROM flocks WHERE id = $1) AS budget_locked,
                  (SELECT budget_ceiling FROM flocks WHERE id = $1) AS budget_ceiling
             FROM ${PRESENT_ANSWERS} WHERE bs.flock_id = $1`,
          [link.flock_id]
        );
        const row = (counts.rows && counts.rows[0]) || {};
        // Open: three PRESENT member sharers, as the member reader asks.
        // Settled: the crowd it settled over (routes/budget.js,
        // settledCrowdHolds), so a member leaving after the settle does not
        // take the band back off the link and, with it, name who had shared.
        const isReady = row.budget_locked
          ? await settledCrowdHolds((q, p) => pool.query(q, p), link.flock_id)
          : parseInt(row.non_skip_count || 0) >= 3;
        const [population, own] = await Promise.all([
          answeringPopulation((q, p) => pool.query(q, p), link.flock_id),
          pool.query(
            'SELECT amount, skipped FROM budget_submissions WHERE flock_id = $1 AND guest_rsvp_id = $2',
            [link.flock_id, g.id]
          ),
        ]);
        const fr = { budget_locked: row.budget_locked, budget_ceiling: row.budget_ceiling };
        const mine = (own.rows && own.rows[0]) || null;
        budget = {
          enabled: true,
          context: link.budget_context || null,
          locked: !!fr.budget_locked,
          submissionCount: parseInt(row.total_submissions || 0),
          totalMembers: population.total,
          isReady,
          // The WHO gate (a visible 'in' guest, checked above and here) on
          // top of the WHEN gate (settledCeiling) on top of the count gate.
          ceiling: g.status === 'in' && isReady ? settledCeiling(fr.budget_locked, fr.budget_ceiling) : null,
          userSubmitted: !!mine,
          userAmount: mine && !mine.skipped ? parseFloat(mine.amount) : null,
          userSkipped: mine ? !!mine.skipped : false,
        };
      }

      const reconfirm = link.reconfirm_opened_at
        ? await reconfirmState((q, p) => pool.query(q, p), link.flock_id)
        : null;

      // The guest's own night-of answer is a fact about an OPEN window, like
      // the roster's: a page opened on a past plan does not say "you said
      // still in" about a night that is over.
      const windowOpen = !!(reconfirm && reconfirm.open);
      res.json({
        name: g.name,
        status: g.status,
        reconfirmed: windowOpen && answeredWindow(g.reconfirmed_at, link.reconfirm_opened_at),
        reconfirm: windowOpen ? reconfirm : null,
        budget,
      });
    } catch (err) {
      console.error('Guest state error:', err);
      res.status(500).json({ error: 'Could not load your answers' });
    }
  }
);

// ---------------------------------------------------------------------------
// POST /api/guest/:token/reconfirm — { guestToken }
//   -> { reconfirmed, count, total, deadline }
//
// The night-of tap, from the link. The window is opened by
// services/reconfirmSweep.js a few hours before a confirmed plan and closes at
// the plan's time (utils/reconfirm.js decides both, in SQL). Inside it, every
// person who is going says so again, once. A guest who is out has nothing to
// reconfirm (409); a guest who already tapped gets the current count rather
// than an error, because the count is what they came back for. Announced to
// the members over the same fan-out a guest RSVP uses, so the chat's "4 of 7
// still in" moves as the link is answered.
// ---------------------------------------------------------------------------
router.post('/:token/reconfirm',
  [
    param('token').trim().isLength({ min: LINK_TOKEN_PARAM_MIN, max: LINK_TOKEN_PARAM_MAX }),
    scalarOnly(body('guestToken'), 'guest token').isUUID().withMessage('RSVP first'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });
      const link = await resolveLink(req.params.token);
      if (!link) return res.status(404).json({ error: 'This invite link is no longer active' });
      if (flockIsOver(link)) return res.status(409).json({ error: 'This plan is over' });

      const guest = await pool.query(
        `SELECT id, name, status, reconfirmed_at FROM guest_rsvps
         WHERE guest_token = $1 AND flock_id = $2 AND COALESCE(is_hidden, false) = false`,
        [req.body.guestToken, link.flock_id]
      );
      if (!guest.rows.length) return res.status(403).json({ error: 'RSVP first' });
      const g = guest.rows[0];
      if (g.status !== 'in') {
        return res.status(409).json({
          code: 'NOT_IN',
          error: "You're down as out. Tap I'm in first if that changed.",
        });
      }

      // Budget the identity now, before the state read: the NOT_OPEN and
      // already-tapped answers below each cost a four-subquery statement, and
      // a tapped guest replaying them at the general limiter's rate is load
      // with nothing to show for it.
      if (!allowGuestAction(g.id)) {
        const ms = guestActionRetryMs(g.id);
        return res.status(429).json(refusalBody(res, ms, `You can answer again ${waitPhrase(ms)}.`));
      }

      const run = (q, p) => pool.query(q, p);
      const before = await reconfirmState(run, link.flock_id);
      if (!before.open) {
        return res.status(409).json({
          code: 'NOT_OPEN',
          error: 'Flock asks this in the last few hours before a plan. Nothing to answer yet.',
        });
      }

      // Window-bound, like the member tap (utils/reconfirm.js): the write
      // re-checks the window and changes only a row that has not answered
      // it. Zero rows is "already" or "just closed"; the re-read says which.
      const write = await pool.query(RECONFIRM_GUEST_WRITE_SQL, [g.id, link.flock_id]);
      const after = await reconfirmState(run, link.flock_id);
      if ((write.rowCount || 0) === 0) {
        if (!after.open) {
          return res.status(409).json({
            code: 'NOT_OPEN',
            error: 'That window just closed. The plan moved or was called off.',
          });
        }
        return res.json({ reconfirmed: true, already: true, count: after.count, total: after.total, deadline: after.deadline });
      }

      try {
        const io = req.app.get('io');
        if (io) {
          await emitToFlockMembers(io, link.flock_id, 'flock_reconfirmed', {
            flockId: link.flock_id,
            guestId: guestEntryId(g.id),
            name: g.name,
            isGuest: true,
            count: after.count,
            total: after.total,
          });
        }
      } catch (emitErr) {
        console.error('Guest reconfirm fan-out failed:', emitErr.message);
      }

      res.json({ reconfirmed: true, count: after.count, total: after.total, deadline: after.deadline });
    } catch (err) {
      console.error('Guest reconfirm error:', err);
      if (!res.headersSent) res.status(500).json({ error: 'Could not save that' });
    }
  }
);

// ---------------------------------------------------------------------------
// POST /api/guest/:token/join — the invited person joins the flock FOR REAL.
//
// This is the whole point of the page. Before this route existed, an invite
// link was a dead end: a stranger could see the plan, answer it and vote on it,
// and had no way at all to reach the conversation the plan was being made in.
// The only path into a flock was the host manually inviting an account that
// already existed, which is not something the person holding the link can do.
//
// WHY THIS IS AUTHENTICATED, AND WHY THE CHAT WILL NEVER BE OPEN TO GUESTS.
// Everything else in this file is unauthenticated on purpose: reading a plan
// and saying "I'm in" is inert. Posting into a flock's chat is not. A guest has
// no age gate (the 13+ floor is checked from a stored date of birth), no
// account to suspend, no ban to enforce and no report trail. Unauthenticated
// posting would put unmoderated user content on a public link, which is the
// exact shape of an Apple Guideline 1.2 rejection. So joining is the primary
// action on the invite page, and the account is what buys the chat.
//
// WHAT IT COSTS THE FLOCK. Anyone holding the link can join, which is the same
// trust model the link already had for RSVPs and votes: the token IS the
// credential, and a host who leaked it revokes and re-shares (routes/flocks.js
// { regenerate: true }). What is different is that a member is a real account,
// so the moderation stack that guests are outside of applies in full: bans
// (authenticate refuses a banned account before this handler runs), blocks (the
// ROSTER GATE below refuses the membership outright, and the join fan-out is
// block-aware on top of it), reports, and the 13+ floor.
//
// GATES, in the order they refuse:
//   401  no session                     (authenticate)
//   403  banned account                 (authenticate)
//   403  unverified email               (requireVerified, plus the EXISTS in
//                                        the write itself, plus the deny list
//                                        in middleware/auth.js — three layers,
//                                        deliberately, because this is now the
//                                        SECOND statement in the codebase that
//                                        promotes anybody to accepted flock
//                                        membership and it must carry the same
//                                        invariant as the first)
//   404  unknown / revoked link, or a deleted flock — byte-identical to the
//        other three routes, so this one cannot become the enumeration oracle
//        the others were written to avoid
//   403  somebody already on this plan's accepted roster is in a block with
//        the caller, in either direction. Names nobody: see the gate itself.
//   409  the plan is cancelled or completed
//   409  this link has already pulled in as many accounts as the plan holds.
//        A CAP, not a rate: waiting frees nothing, so it is not a 429. The
//        per-account tap throttle on the same route IS a 429, and it names
//        the hour it actually runs on.
//
// ALREADY A MEMBER is a 200, not an error. Someone who is already in the flock
// and taps their own invite link wants the chat, not a lecture; they get sent
// to the same place, with `joined: false` so the client can stay quiet about it.
// ---------------------------------------------------------------------------

// A leaked link must not be able to pack a flock. 50 accepted members is far
// above any real group and matches the guest cap this file already enforces, so
// the two doors into a flock have the same ceiling.
const LINK_JOIN_MEMBER_CAP = 50;

// And one account cannot spend the route in a loop. Keyed on `userId|flockId`:
// both halves are integers the server resolved (the id came off a verified JWT,
// the flock id off the link lookup), so unlike the unauthenticated counters
// above there is no caller-supplied spelling to defeat it with.
const JOINS_PER_USER_PER_FLOCK = 10;
const JOIN_WINDOW_MS = 60 * 60 * 1000;
const JOIN_MAX_KEYS = 20000;

const joinCounter = createGuestCounter({
  name: 'link-join',
  limit: JOINS_PER_USER_PER_FLOCK,
  windowMs: JOIN_WINDOW_MS,
  maxKeys: JOIN_MAX_KEYS,
});
const joinLog = joinCounter.entries;

router.post('/:token/join',
  authenticate,
  requireVerified,
  param('token').trim().isLength({ min: LINK_TOKEN_PARAM_MIN, max: LINK_TOKEN_PARAM_MAX }),
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ error: 'Invalid link' });

      const link = await resolveLink(req.params.token);
      // The same sentence the other three routes answer a dead token with. A
      // signed-in caller must not be able to learn more about which tokens
      // exist than an anonymous one can.
      if (!link) return res.status(404).json({ error: 'This invite link is no longer active' });
      if (flockIsOver(link)) {
        return res.status(409).json({ error: 'This plan is over. Ask them to start a new one.' });
      }

      if (!joinCounter.allow(`${req.user.id}|${link.flock_id}`)) {
        // "Give it a minute" was wrong by a factor of sixty: JOIN_WINDOW_MS is
        // an hour. Somebody who tapped the link too many times waited a minute
        // on the strength of that line, was refused again, and had no way to
        // tell a throttle from a dead invite.
        const ms = joinCounter.retryAfterMs(`${req.user.id}|${link.flock_id}`);
        return res.status(429).json(refusalBody(res, ms,
          `You have opened this invite a lot in the last hour. You can try again ${waitPhrase(ms)}.`));
      }

      // Already in? Answer before touching anything, so the common re-tap costs
      // one indexed read and writes nothing.
      const existing = await pool.query(
        'SELECT status FROM flock_members WHERE flock_id = $1 AND user_id = $2',
        [link.flock_id, req.user.id]
      );

      // The guest identity this account used before it was an account, if the
      // page carried one through signup. Shape-checked here rather than by a
      // validator, because an unusable value means "hide nothing", never "the
      // join fails": the membership is the point and the cleanup is riding.
      const rawGuestToken = req.body && req.body.guestToken;
      const guestUuid = (typeof rawGuestToken === 'string'
        && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawGuestToken))
        ? rawGuestToken : null;

      // The block rule for a NEW membership is asked inside the join's
      // transaction below, under the plan's row lock (BLOCKS HOLD ON THE LINK
      // DOOR TOO). An account that is already an accepted member is answered
      // here, first, and is never asked it.
      if (existing.rows.length && existing.rows[0].status === 'accepted') {
        // ALREADY IN, BUT THE GUEST ROW STILL GOES (guest and DM audit,
        // 2026-09-05). A member without the app opens the link on a laptop,
        // answers by name, then taps "Sign in and join". The join answered
        // joined: false here, before the transaction that retires the guest
        // row, so the roster listed them twice and "going" was one too high
        // for good. The same hide and the same vote carry the new-member path
        // runs, and in ONE transaction the way that path runs them: the hide
        // and the vote used to be two autocommits on the pool, so a failure
        // between them retired the guest row and dropped its vote, and the
        // vote copy took no flockvote: lock (see carryGuestVote for the rule
        // it follows now). Still best effort: a stale or garbage token matches
        // nothing, and any failure rolls both back and leaves the re-tap a
        // plain "you are already in". Announced after the response exactly
        // as the new-member path announces it.
        //
        // THE PLAN'S STATE IS DECIDED IN HERE, UNDER THE PLAN'S ROW LOCK, NOT
        // BY flockIsOver ABOVE. That check read the link on the pool before
        // this transaction. The open-plan test inside the hide is a read and
        // not a lock, and carryGuestVote reports `closed` only when its own
        // vote write is refused, so a plan cancelled or completed after the
        // hide still had it committed whenever the retired row held no vote
        // or the member's own vote was newer: the answer left the record of a
        // plan that was already over. And the order was wrong for a plan
        // delete, which locks this row and then cascades into the guest row:
        // the hide held the guest row while the carry's vote write waited on
        // this row's key share, and one of the two failed with a deadlock,
        // which could as easily be the host's delete. So the row is taken
        // here, after flockvote: and before the guest row, the order every
        // join uses (flockvote:, then the plan's row, then what the join
        // writes). A cancel is an UPDATE on this row and waits for the
        // COMMIT, so the status read under it is the one the hide commits
        // against. A plan deleted first leaves no row, and the hide's own
        // open-plan test then retires nothing.
        let hiddenGuestId = null;
        let carriedVote = null;
        if (guestUuid) {
          let retireClient = null;
          try {
            retireClient = await pool.connect();
            await retireClient.query('BEGIN');
            // The vote routes' lock first, the order every vote writer takes
            // (utils/guestRsvp.js lockVoteSlot).
            await lockVoteSlot((q, p) => retireClient.query(q, p), link.flock_id, req.user.id);
            // The same two statements, and the same reading of them, as the
            // new-member path below, so a fixture that answers one path
            // answers both.
            await retireClient.query('SELECT id FROM flocks WHERE id = $1 FOR UPDATE', [link.flock_id]);
            const locked = await retireClient.query('SELECT status FROM flocks WHERE id = $1', [link.flock_id]);
            const planOver = TERMINAL_FLOCK_STATUSES.has(String((locked.rows[0] && locked.rows[0].status) || ''));
            if (!planOver) {
              const hid = await retireClient.query(RETIRE_ON_LINK_JOIN_SQL, [link.flock_id, guestUuid, req.user.id]);
              hiddenGuestId = hid.rows.length ? hid.rows[0].id : null;
              if (hiddenGuestId) {
                carriedVote = await carryGuestVote(
                  (q, p) => retireClient.query(q, p), link.flock_id, req.user.id, [hiddenGuestId]
                );
              }
            }
            // Under the row lock the carry cannot find the plan closed; if it
            // ever does, the hide goes back with it, as on every other door.
            if (planOver || (carriedVote && carriedVote.closed)) {
              await retireClient.query('ROLLBACK');
              hiddenGuestId = null;
              carriedVote = null;
            } else {
              await retireClient.query('COMMIT');
            }
          } catch (hideErr) {
            if (retireClient) await retireClient.query('ROLLBACK').catch(() => {});
            hiddenGuestId = null;
            carriedVote = null;
            console.error('Guest row retire for an existing member failed:', hideErr.message);
          } finally {
            if (retireClient) retireClient.release();
          }
        }
        res.json({ flockId: link.flock_id, flockName: link.name, joined: false });
        if (hiddenGuestId != null) {
          try {
            const io = req.app.get('io');
            if (io) {
              await emitToFlockMembers(io, link.flock_id, 'content_removed', {
                contentType: 'guest_rsvp',
                contentId: hiddenGuestId,
                flockId: link.flock_id,
              });
              // The tally moved whether the vote came across or the member's
              // own newer vote stood: the guest vote left the guest ledger
              // either way. The same tailored new_vote the new-member path
              // sends, rather than a bare venue name every client had to
              // refetch the tally for.
              if (carriedVote) {
                await broadcastGuestVote(io, link.flock_id, carriedVote.venueName);
              }
            }
          } catch (emitErr) {
            console.error('Guest row retire fan-out failed:', emitErr.message);
          }
        }
        return;
      }
      const wasInvited = existing.rows.length > 0;

      // The cap check and the write run in one transaction behind the same
      // per-flock advisory lock the guest INSERT uses, for the same reason:
      // read-then-write on a route several people can hit at once lets every
      // concurrent caller read the same under-cap number and all of them land.
      const client = await pool.connect();
      let joined = false;
      let overCap = false;
      let planOver = false;
      let refused = false;
      try {
        await client.query('BEGIN');
        // A join that may carry a guest vote takes the vote routes' flockvote:
        // lock before anything else, the order every vote writer takes it in.
        // It used to reach that lock inside carryGuestVote, after the row lock
        // below, while a vote from this person's phone held the lock and
        // waited on the row: a deadlock, and one of the two failed
        // (utils/guestRsvp.js lockVoteSlot).
        if (guestUuid) {
          await lockVoteSlot((q, p) => client.query(q, p), link.flock_id, req.user.id);
        }
        // The flock row lock next, the same one POST /api/billing/:flockId/
        // create holds while it reads the accepted roster and commits a bill
        // divided across it. The advisory lock below serialises this route
        // against itself and nothing in billing takes it, so the INSERT under
        // it could commit between billing's read and billing's COMMIT, and the
        // bill would land split across everybody but the person who had just
        // walked in through the link. Under the row lock a link join either
        // commits before billing reads, and is counted, or waits until billing
        // commits, and the bill was created against the roster it read. The
        // order is flockvote:, then the row, then flock_join:, and no
        // transaction anywhere takes any two of them the other way round.
        await client.query('SELECT id FROM flocks WHERE id = $1 FOR UPDATE', [link.flock_id]);
        // flockIsOver read the link on the pool before this transaction, so a
        // cancel landing in between still seated a new member on a plan that
        // had just closed, and hid their guest row while carryGuestVote, which
        // reads the status itself, refused to copy its vote. A cancel is an
        // UPDATE on the row just locked, so what this reads is what the join
        // commits against, the rule POST /api/flocks/:id/join follows.
        const locked = await client.query('SELECT status FROM flocks WHERE id = $1', [link.flock_id]);
        if (TERMINAL_FLOCK_STATUSES.has(String((locked.rows[0] && locked.rows[0].status) || ''))) {
          planOver = true;
          await client.query('ROLLBACK');
        }

        // BLOCKS HOLD ON THE LINK DOOR TOO (security round 5, 2026-08-20).
        //
        // Until this check, the header above claimed "blocks (the join fan-out
        // below is block-aware)" and only the ANNOUNCEMENT was. The membership
        // itself was minted regardless, so a share link, a bearer credential
        // that spreads by design through group chats and screenshots, was a
        // way past the one control the product offers for exactly this.
        //
        // WHAT THAT BOUGHT AN ATTACKER, and why mutual invisibility made it
        // worse rather than better. B, blocked by A, gets the link to A's plan
        // and joins. B is now an accepted member of the flock A is going to:
        // the venue, the time, the chat the rest of the group holds about the
        // night. And because every read in routes/flocks.js and every socket
        // fan-out in sockets/handlers.js filters the pair out of each other's
        // view, A is never shown that B is there. The block did not keep B away
        // from A's evening; it hid B from A while B walked into it.
        //
        // The rule is the one POST /api/flocks (invited_user_ids) and POST
        // /:id/invite already enforce in the other direction: a blocked pair
        // does not become co-members. Applied across the WHOLE accepted roster,
        // not just the host, because "who is at this plan" is what the joiner
        // learns and what the members are exposed to; the host is one of them,
        // not the only one that counts. Bidirectional, matching utils/blocks.js:
        // it does not matter which side pressed the button. One set-based
        // query, the same statement the in-app accept asks (utils/blocks.js
        // ROSTER_BLOCK_SQL), because the invite rules check a block only
        // between the inviter and each invitee, so a member inviting somebody
        // another member had blocked was the same walk-in through the other
        // door.
        //
        // UNDER THE ROW LOCK, BEFORE THE WRITE. It used to run on the pool
        // before this transaction, and that left a gap between the two doors:
        // Bob's link join read the roster while Alice was still only invited,
        // Alice's in-app accept then took this lock, read no Bob and
        // committed, and Bob's transaction seated him beside her. Both doors
        // ask it under this lock now, so whichever commits second reads the
        // first one's member. A refusal holds the row for one read and never
        // takes the flock_join: lock.
        //
        // ALREADY-ACCEPTED MEMBERS ARE NOT REFUSED. Two people already in a
        // flock who then block each other stay where they were; that is the
        // existing behaviour everywhere else, the flock's own reads already keep
        // them apart, and turning a re-tap of your own plan's link into a 403
        // would be a new eviction rule smuggled in through a share link. They
        // were answered above and never reach this.
        //
        // The refusal names no one. Telling B which member blocked them would
        // hand over exactly the fact the block exists to withhold, that A is on
        // this plan, so the sentence is the same one whoever is on the roster.
        if (!planOver) {
          const blocked = await client.query(ROSTER_BLOCK_SQL, [link.flock_id, req.user.id]);
          if (blocked.rows.length > 0) {
            refused = true;
            await client.query('ROLLBACK');
          }
        }

        if (!planOver && !refused) {
          await client.query("SELECT pg_advisory_xact_lock(hashtext('flock_join:' || $1::text))", [String(link.flock_id)]);
        }

        // An already-invited account is not new weight on the flock: the host
        // put them there. Only a link walk-up is capped.
        if (!planOver && !refused && !wasInvited) {
          const count = await client.query(
            "SELECT COUNT(*)::int AS n FROM flock_members WHERE flock_id = $1 AND status = 'accepted'",
            [link.flock_id]
          );
          if (count.rows[0].n >= LINK_JOIN_MEMBER_CAP) {
            overCap = true;
            await client.query('ROLLBACK');
          }
        }

        if (!planOver && !refused && !overCap) {
          // The EXISTS clause is the last line of the unverified-account gate,
          // written where the membership is actually minted. requireVerified
          // above and the middleware deny list both already refuse this
          // request, so in normal operation it never decides anything. It is
          // here because "an unverified account is never an accepted member"
          // must be a property of the write, not of two middlewares both
          // continuing to be mounted. IS NOT FALSE, not = TRUE, for the reason
          // routes/flocks.js records: a NULL must read as "not gated".
          const ins = await client.query(
            `INSERT INTO flock_members (flock_id, user_id, status, joined_at)
             SELECT $1::int, $2::int, 'accepted', NOW()
             WHERE EXISTS (SELECT 1 FROM users u WHERE u.id = $2::int AND u.email_verified IS NOT FALSE)
             ON CONFLICT (flock_id, user_id)
             DO UPDATE SET status = 'accepted', joined_at = NOW()
             WHERE flock_members.status <> 'accepted'
             RETURNING id`,
            [link.flock_id, req.user.id]
          );
          joined = ins.rowCount > 0;
          // The convert-and-count-twice hole. A guest who RSVPed by name and
          // then made the account this route exists to sell was on the plan
          // twice, forever: the membership landed and nothing anywhere touched
          // the guest_rsvps row, so "5 going" stood over 4 people and the same
          // name sat in the roster twice, on every member's app and on the
          // invite page every other invitee opens. The page stashes the guest
          // identity's UUID through signup (services/inviteHandoff.js) and
          // presents it here, and it is hidden in the same transaction the
          // membership commits in. The UUID proves only that the device
          // answered, so the statement also checks that the name on the row
          // fits this account's (RETIRE_ON_LINK_JOIN_SQL, where the rule and
          // its reasons live). HIDE, not delete: hidden rows keep their cap
          // slot by the ledger's own rule, and every read already filters
          // is_hidden. A stale or garbage token, or somebody else's answer,
          // matches nothing and must never fail the join, which is why this is
          // a best-effort UPDATE and not a validator refusal.
          if (guestUuid) {
            const hid = await client.query(RETIRE_ON_LINK_JOIN_SQL, [link.flock_id, guestUuid, req.user.id]);
            // Remembered for the fan-out after the response (see below).
            res.locals.hiddenGuestId = hid.rows.length ? hid.rows[0].id : null;
            // THE VOTE COMES WITH THEM. Hiding the guest row drops its vote
            // from every tally (both read paths filter on is_hidden), so a
            // guest who voted for a bar and then made an account watched that
            // bar lose a vote at the moment they joined, with nothing said.
            // As ONE vote: the copy used to be ON CONFLICT DO NOTHING, which
            // left a member who already held a vote for another venue holding
            // two. carryGuestVote keeps the newer pick, under the flockvote:
            // lock, in this transaction.
            if (res.locals.hiddenGuestId) {
              res.locals.carriedVote = await carryGuestVote(
                (q, p) => client.query(q, p), link.flock_id, req.user.id, [res.locals.hiddenGuestId]
              );
              // Under the row lock the status read above cannot change, so
              // this is not expected; if the carry is ever refused because
              // the plan is over, the join is the 409 a closed plan gets
              // rather than a hidden row whose vote was not copied.
              if (res.locals.carriedVote && res.locals.carriedVote.closed) {
                planOver = true;
                res.locals.hiddenGuestId = null;
                res.locals.carriedVote = null;
                await client.query('ROLLBACK');
              }
            }
          }
          if (!planOver) await client.query('COMMIT');
        }
      } catch (txErr) {
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }

      if (planOver) {
        // The same answer flockIsOver gives at the top of this route.
        return res.status(409).json({ error: 'This plan is over. Ask them to start a new one.' });
      }

      if (refused) {
        // The in-app accept's refusal, word for word (utils/blocks.js).
        return res.status(403).json(ROSTER_BLOCK_REFUSAL);
      }

      if (overCap) {
        // 409 for the same reason the guest cap above is one: LINK_JOIN_MEMBER_CAP
        // is a ceiling on the plan, not a rate on this account. No amount of
        // waiting frees a seat, and the sentence already told the caller that
        // while the status code was telling their client the opposite.
        return res.status(409).json({
          error: 'This plan is full. Ask them to add you in the app.',
          flockFull: true,
        });
      }

      res.json({ flockId: link.flock_id, flockName: link.name, joined });

      // Everything below is after the response: the membership is committed and
      // the joiner is not waiting on the rest of the flock finding out.
      if (!joined) return;
      try {
        const io = req.app.get('io');
        if (io) {
          // Per-member fan-out, not the `flock:{id}` room, and block-aware —
          // the same shape POST /api/flocks/:id/join uses, so a person joining
          // through a link is announced exactly like a person accepting an
          // invite, and never to someone who blocked them.
          // The guest row this account replaced was hidden in the join's own
          // transaction, but the hide reached nobody: every open client kept
          // the guest entry AND appended the member below, so the host saw
          // the same person twice and one too many going until a refetch.
          // The event a moderator takedown sends drops the entry and its
          // count on every client (App.js applyTakedownToFlocks). Unfiltered,
          // like a takedown: a row disappearing names nobody. Sent first, so
          // the count never passes through the doubled state.
          if (res.locals.hiddenGuestId != null) {
            await emitToFlockMembers(io, link.flock_id, 'content_removed', {
              contentType: 'guest_rsvp',
              contentId: res.locals.hiddenGuestId,
              flockId: link.flock_id,
            });
          }
          // The vote left the guest ledger inside the transaction above, into
          // the member one or, when the member's own newer vote stood, nowhere,
          // so open clients have to re-tally either way or they keep showing a
          // guest vote the server has already retired.
          if (res.locals.carriedVote) {
            await broadcastGuestVote(io, link.flock_id, res.locals.carriedVote.venueName);
          }
          // With how many are going now, as the in-app accept sends it
          // (utils/guestRsvp.js goingCount): a card that never held the
          // retired guest row had nothing to take off its count above.
          const going = await goingCount((q, p) => pool.query(q, p), link.flock_id);
          await emitToFlockExcludingBlocked(io, link.flock_id, req.user.id, 'flock_invite_responded', {
            flockId: link.flock_id,
            userId: req.user.id,
            userName: req.user.name,
            // req.user never carries the photo (utils/ownAvatar).
            userImage: await ownAvatar(req.user.id),
            action: 'accepted',
            ...(going == null ? {} : { going }),
          });
        }
        const host = await pool.query('SELECT creator_id, name FROM flocks WHERE id = $1', [link.flock_id]);
        if (host.rows.length && host.rows[0].creator_id !== req.user.id) {
          // THE SAME WINDOW AS AN INVITE ACCEPTANCE, not a second one.
          //
          // This used to push directly, one notification per joiner. A link is
          // the path a whole group arrives on at once, which made it the most
          // likely place to produce the burst routes/flocks.js built the RSVP
          // digest to stop: every one of those pushes shares an
          // apns-collapse-id, so eight of nine were destroyed on the lock
          // screen by the ninth and the host was interrupted nine times to
          // learn one thing.
          //
          // Keyed on the flock id, which is what flocks.js keys on, so a plan
          // filling through both doors at once still costs the host one
          // notification a minute rather than two.
          const { claimRsvpPush } = require('./flocks');
          const firstOfWindow = claimRsvpPush({
            io,
            flockId: link.flock_id,
            hostId: host.rows[0].creator_id,
            flockName: host.rows[0].name,
            joinerName: req.user.name,
            joinerId: req.user.id,
          });
          if (firstOfWindow) {
            await pushIfOffline(io, host.rows[0].creator_id,
              `${req.user.name} is going!`,
              host.rows[0].name,
              { type: 'flock_rsvp', flockId: String(link.flock_id), fromUserId: String(req.user.id) }
            );
          }
        }
      } catch (announceErr) {
        console.error('Link join announce error:', announceErr.message);
      }
    } catch (err) {
      console.error('Link join error:', err);
      if (!res.headersSent) res.status(500).json({ error: 'Could not join this flock' });
    }
  }
);

module.exports = {
  router,
  newLinkToken,
  LINK_TOKEN_ALPHABET,
  LINK_TOKEN_LENGTH,
  LINK_TOKEN_PARAM_MAX,
  allowNewGuest,
  normalizeGuestName,
  newGuestLog,
  // Round 23 — exposed for __tests__/guestSurfaceAbuse.test.js, which pins the
  // ceilings and the eviction order rather than trusting them.
  allowGuestAction,
  guestActionLog,
  // The counter factory itself, so its eviction ORDER can be exercised on a
  // ten-key instance instead of by flooding the twenty-thousand-key one.
  createGuestCounter,
  GUEST_ACTIONS_PER_HOUR,
  GUEST_ACTION_MAX_KEYS,
  NEW_GUESTS_PER_IP_PER_FLOCK,
  NEW_GUEST_MAX_KEYS,
  TERMINAL_FLOCK_STATUSES,
  // The join path — pinned by __tests__/inviteJoinFlow.test.js, which exercises
  // the ceilings rather than trusting them, and clears joinLog between cases.
  rosterFor,
  firstNameOnly,
  ROSTER_LIMIT,
  LINK_JOIN_MEMBER_CAP,
  JOINS_PER_USER_PER_FLOCK,
  joinLog,
};
