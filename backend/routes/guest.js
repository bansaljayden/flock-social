const express = require('express');
const crypto = require('crypto');
const net = require('net');
const jwt = require('jsonwebtoken');
const { body, param, validationResult } = require('express-validator');
const pool = require('../config/database');
const {
  rejectIfProfane, moderateVenueText, readsLikeContact, VENUE_REJECTED_MESSAGE,
} = require('../utils/moderation');
// carryGuestVote is the one-vote rule for a guest who becomes a member; the
// join route below uses it on both of its paths, and routes/flocks.js on the
// in-app accept. RETIRE_ON_LINK_JOIN_SQL is which guest row that join may
// retire (whose name it has to carry), and lockVoteSlot the lock it takes
// first; utils/guestRsvp.js has why for both.
const {
  guestEntryId, carryGuestVote, lockVoteSlot, RETIRE_ON_LINK_JOIN_SQL, RETIRE_HOST_ON_CLAIM_SQL, goingCount,
  guestVotesFull,
} = require('../utils/guestRsvp');
const {
  PLACES_UP, listVenueOptions, distinctPlaces, putUpHostPlaces, putUpGuestPlace,
} = require('../utils/venueOptions');
// Shape before content — see validators/shape.js.
const { scalarOnly, freeText } = require('../validators/shape');
const { broadcastGuestRsvp, emitToFlockExcludingBlocked, emitToFlockMembers } = require('../sockets/handlers');
// The ONE authenticated route in this file (POST /:token/join).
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
const { broadcastGuestVote, VOTE_PLAN_LOCK_SQL, VOTE_WRITE_LOCK_SQL, votingClosedFor } = require('./venues');
const { pushIfOffline } = require('../services/pushHelper');
const { listedIdFor, isListedPlace } = require('../services/listedNights');
const { activeDealsForVenues, leadDeals } = require('../utils/venueDeals');
// The budget door for a guest runs the member door's settle and publication
// (routes/budget.js exports them for exactly this), so there is one of each.
const {
  PRESENT_ANSWERS, settledCeiling, settleIfComplete, answerPayload, emitAnswer,
  pushBudgetSet, answeringPopulation, settleAfterPopulationChange, settledCrowdHolds,
} = require('./budget');
const { reconfirmState, RECONFIRM_GUEST_WRITE_SQL, answeredWindow } = require('../utils/reconfirm');
// Every refusal in this file is read by a stranger with no account, no app and no way to
// ask anyone what happened, so the window it names has to be the real one.
const { waitPhrase, refusalBody } = require('../utils/retryAfter');
const { ownAvatar } = require('../utils/ownAvatar');
// A plan started on the website takes the checks, the link expiry and the link address a plan
// made in the app takes.
const { eventTimeField, VENUE_ADDRESS_MAX, LINK_EXPIRES_AT_SQL } = require('./flocks');
const { isPlaceIdShaped } = require('../utils/places');
const { inviteBase } = require('../utils/inviteBase');
const { validTimeZone } = require('../utils/venueZone');
const { weeklyClock, nextWeeklyTime, OTHER_WEEK_MS } = require('../utils/webPlanWeekly');
const {
  voteForOwnPlace, lockPlace, moveToPlace, dropPlace, unlockPlace, moveTime, toOtherWeek,
} = require('../utils/webPlanChange');
const { planCalendar } = require('../utils/planCalendar');

const router = express.Router();

// Guest access (NO auth) — the cold-start growth mechanic.

// The alphabet stays look-alike-free (no 0/O/1/I/l) because these tokens get
// read aloud and retyped; log2(55) ≈ 5.78 bits per character.
const LINK_TOKEN_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789'; // gitleaks:allow -- character set for token generation, not a credential
// The floor is 128: this is the app's only unauthenticated door and the token is the
// entire credential.
const LINK_TOKEN_LENGTH = 24;
// Accept legacy 12-char tokens (min 8 predates this file) up to the widened
// column (VARCHAR(64), migration 022). One definition for all three routes.
const LINK_TOKEN_PARAM_MIN = 8;
const LINK_TOKEN_PARAM_MAX = 64;

const newLinkToken = () => {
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

// Caps new guests per link. Guest votes count in the tally, so 50 made-up guests could outvote
// a group of five.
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
      // No delete-before-set here, unlike routes/checkin.js's tapCache and utils/places.js, which
      // evict by age: this evicts by use, and nothing reads insertion order.
    }
    if (entry.count >= limit) return false;
    entry.count += 1;
    if (entries.size > maxKeys) evict(now);
    return true;
  }

  // When this key's window ends, in milliseconds.
  function retryAfterMs(key) {
    const entry = entries.get(String(key));
    if (!entry) return 0;
    const now = Date.now();
    if (now > entry.resetAt || entry.count < limit) return 0;
    return Math.max(1, entry.resetAt - now);
  }

  return { name, allow, retryAfterMs, entries, limit, windowMs, maxKeys };
}

// Abuse stays bounded by the per-plan ledger cap below, the per-row action budget, and
// the same hour window: a flood from one address still cannot fill a plan.
const NEW_GUESTS_PER_IP_PER_FLOCK = 30;
const NEW_GUEST_WINDOW_MS = 60 * 60 * 1000;
const NEW_GUEST_MAX_KEYS = 5000;

// The most guest answers one plan holds. A plan started on the website has no member list beside
// them, and a club's weekly one keeps four weeks of names.
const GUEST_ROWS_CAP = 50;
const WEB_PLAN_ROWS_CAP = 200;
const rowsCapOf = (link) => (link.from_web === true ? WEB_PLAN_ROWS_CAP : GUEST_ROWS_CAP);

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

// allowNewGuest bounds how many identities a caller may MINT.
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

// A ceiling on what one guest identity can make the server READ, for POST /:token/me,
// which the page asks on every load and which costs about eight statements.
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

// A flock that is over is not a live write surface.
const TERMINAL_FLOCK_STATUSES = new Set(['completed', 'cancelled']);
const flockIsOver = (link) => TERMINAL_FLOCK_STATUSES.has(String(link.status || ''));

// Two display names are "the same" for takedown purposes if they differ only by case,
// surrounding space, or runs of whitespace.
function normalizeGuestName(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

// The comparison is normalised on both sides: SQL lowercases, trims and
// collapses whitespace runs in the stored name, normalizeGuestName does the
// same to the candidate. It runs on the SANITIZED name, because freeText's
// customSanitizer has already fired by the time a handler reads req.body — so
// `B<b></b>ob` is compared as `bob` and markup cannot split a removed name past
// the guard the way it once split words past the profanity filter.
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

// Did this identity's answer leave because its person joined the plan as a member? The refusal
// to send, or null when it did not. A row with no account recorded still reads as joined.
const JOINED_IN_APP = {
  code: 'JOINED_IN_APP',
  error: 'You joined this plan in the app, so your answer and the chat are there now.',
};
// That person is no longer on the plan, so the page starts them over as a new guest.
const LEFT_IN_APP = {
  code: 'LEFT_IN_APP',
  error: 'Your earlier answer is not on this plan anymore. Answer again if you are coming.',
};
async function retiredOnJoin(flockId, guestToken) {
  const r = await pool.query(
    `SELECT (retired_user_id IS NULL OR EXISTS (
              SELECT 1 FROM flock_members fm
               WHERE fm.flock_id = guest_rsvps.flock_id AND fm.user_id = guest_rsvps.retired_user_id
                 AND fm.status = 'accepted')) AS still_member
       FROM guest_rsvps
      WHERE guest_token = $1 AND flock_id = $2
        AND is_hidden IS TRUE AND retired_at IS NOT NULL
      LIMIT 1`,
    [guestToken, flockId]
  );
  if (r.rows.length === 0) return null;
  return r.rows[0].still_member === true ? JOINED_IN_APP : LEFT_IN_APP;
}

// Is this display name already answering on this plan, visibly?
// A guest's own row (`exceptId`) does not count, so "Pat" can become "pat".
async function nameInUse(run, flockId, name, exceptId = null) {
  const r = await run(
    `SELECT 1 FROM guest_rsvps
     WHERE flock_id = $1
       AND COALESCE(is_hidden, false) = false
       AND ($3::int IS NULL OR id <> $3::int)
       AND lower(regexp_replace(btrim(name), '\\s+', ' ', 'g')) = $2
     LIMIT 1`,
    [flockId, normalizeGuestName(name), exceptId]
  );
  return r.rows.length > 0;
}

// On a weekly plan the same people come back every week, often in a browser that has forgotten who
// they are. A name nobody has answered as for this date yet ('none') is theirs to answer as again.
// Never the host's row, whose token is what keeps the plan. $5 is the name as normalizeGuestName
// has it.
const ANSWER_AGAIN_SQL = `UPDATE guest_rsvps
      SET name = $2, status = $3, guest_token = COALESCE($4::uuid, gen_random_uuid()), updated_at = NOW()
    WHERE id = (SELECT id FROM guest_rsvps
                 WHERE flock_id = $1 AND status = 'none' AND is_host IS NOT TRUE
                   AND COALESCE(is_hidden, false) = false
                   AND lower(regexp_replace(btrim(name), '\\s+', ' ', 'g')) = $5
                 ORDER BY id LIMIT 1)
      AND EXISTS (SELECT 1 FROM flocks WHERE id = $1 AND status NOT IN ('completed', 'cancelled'))
    RETURNING id, guest_token, COALESCE(is_hidden, false) AS is_hidden`;

// Resolve a link token to its live flock, or null.
async function resolveLink(token) {
  // creator_id is read for the preview's host line, which a signed-in viewer with a block
  // against the host does not get (GET /:token). A plan started on the website (POST /) has no
  // creator until an account keeps it, and its host is the guest row marked is_host.
  const r = await pool.query(
    `SELECT il.flock_id, f.name, f.event_time, f.venue_name,
            f.venue_id, f.status, f.creator_id,
            COALESCE(u.name, hg.name, '') AS host_name,
            (f.creator_id IS NULL) AS unclaimed, hg.id AS host_guest_id,
            (f.web_ip_hash IS NOT NULL) AS from_web,
            f.budget_enabled, f.budget_context, f.budget_locked,
            f.reconfirm_opened_at, f.web_weekly_zone,
            (f.event_time AT TIME ZONE 'UTC') AS event_at
     FROM flock_invite_links il
     JOIN flocks f ON f.id = il.flock_id
     LEFT JOIN users u ON u.id = f.creator_id
     LEFT JOIN guest_rsvps hg ON hg.flock_id = f.id AND hg.is_host AND f.creator_id IS NULL
                             AND COALESCE(hg.is_hidden, false) = false
     WHERE il.token = $1 AND il.revoked = false
       AND il.expires_at > NOW()
       AND (u.id IS NOT NULL OR f.web_ip_hash IS NOT NULL)`,
    [token]
  );
  return r.rows[0] || null;
}

// The vote counts this page shows, by venue name: counts only, never who voted, and a hidden guest
// RSVP counts for nothing. Weighted as members see it (routes/venues.js): guest votes for a venue
// count for at most the number of member votes cast on the flock, so both pages put the same venue
// first. GUEST_VOTES_FULL (utils/guestRsvp.js) counts every guest vote, there and here. Places put up
// with no vote on them come after, as they do for members.
async function guestTalliesWeighted(flockId) {
  const [rows, membersCast, options] = await Promise.all([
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
    listVenueOptions((q, p) => pool.query(q, p), flockId),
  ]);
  const cap = Math.max(membersCast.rows[0]?.n || 0, 1);
  const full = guestVotesFull();
  const voted = new Set(rows.rows.map((v) => v.venue_name));
  const idOf = new Map(options.map((o) => [o.venue_name, o.venue_id]));
  const unvoted = options.filter((o) => !voted.has(o.venue_name))
    .map((o) => ({ venue_name: o.venue_name, member_votes: 0, guest_votes: 0 }));
  return [...rows.rows, ...unvoted]
    .map((v) => (full
      ? { venue_name: v.venue_name, votes: v.member_votes + v.guest_votes, members: v.member_votes }
      : { venue_name: v.venue_name, votes: v.member_votes + Math.min(v.guest_votes, cap), members: v.member_votes }))
    .sort((a, b) => (b.votes - a.votes) || (b.members - a.members))
    .slice(0, 12)
    .map(({ venue_name, votes }) => ({ venue_name, votes, venue_id: idOf.get(venue_name) || null }));
}

// What the page shows of a tally: each place with its count, and with the newest deal a verified
// venue is running there, as members see it in their vote. Nobody on a link has said their age, so
// no deal on drinks. `pickId` is the plan's own place, which need not be up for a vote. The place
// ids stay here.
async function withDeals(tallies, pickId = null) {
  const ids = [pickId, ...tallies.map((v) => v.venue_id)].filter(Boolean);
  let deals = new Map();
  if (ids.length > 0) {
    try {
      deals = leadDeals(await activeDealsForVenues(ids, { userId: null }));
    } catch (err) {
      console.error('Guest page deals read failed, the places go without:', err.message);
    }
  }
  const dealAt = (id) => (deals.has(id) ? { deal: deals.get(id) } : {});
  return {
    pick: dealAt(pickId),
    venues: tallies.map(({ venue_name, votes, venue_id }) => ({ venue_name, votes, ...dealAt(venue_id) })),
  };
}

// The roster — who is going, who is not, and who has not answered. A plan started on the website
// lists everybody it holds: its host has no other place to see them.
const ROSTER_LIMIT = 60;

// The same reduction `host` uses, in one place, with a length cap so a 60-char
// single-token "first name" cannot be used to pad the payload.
function firstNameOnly(name) {
  return String(name || '').trim().split(/\s+/)[0].slice(0, 24);
}

// Two people on one list with the same first name: a guest who gave more than one word gets the
// first letter of the last, "Theo B". Whoever is there only as Theo stays Theo.
function toldApart(rows) {
  const same = (a, b) => a.name.toLowerCase() === b.name.toLowerCase();
  return rows.map(({ typed, ...p }) => {
    const words = String(typed || '').trim().split(/\s+/);
    const initial = words.length > 1 && words[words.length - 1].match(/[\p{L}\p{N}]/u);
    if (!initial || !rows.some((other) => other.typed !== typed && same(other, p))) return p;
    return { ...p, name: `${p.name} ${initial[0].toUpperCase()}` };
  });
}

// hostGuestId is the guest row that started a plan no account has kept yet, or null.
async function rosterFor(flockId, openedAt = null, hiddenIds = [], hostGuestId = null, limit = ROSTER_LIMIT) {
  const [members, guests] = await Promise.all([
    // flock_members.status is invited | accepted | declined (CHECK constraint, migration
    // 000).
    pool.query(
      `SELECT u.name AS name, fm.status AS status, fm.reconfirmed_at AS reconfirmed_at
       FROM flock_members fm
       JOIN users u ON u.id = fm.user_id
       WHERE fm.flock_id = $1
         AND u.is_banned IS NOT TRUE
         AND NOT (fm.user_id = ANY($3::int[]))
       ORDER BY CASE fm.status WHEN 'accepted' THEN 0 WHEN 'invited' THEN 1 ELSE 2 END, fm.id
       LIMIT $2`,
      [flockId, limit, Array.isArray(hiddenIds) ? hiddenIds : []]
    ),
    pool.query(
      `SELECT name, status, reconfirmed_at, id
       FROM guest_rsvps
       WHERE flock_id = $1 AND COALESCE(is_hidden, false) = false
       ORDER BY CASE status WHEN 'in' THEN 0 WHEN 'out' THEN 1 ELSE 2 END, id
       LIMIT $2`,
      [flockId, limit]
    ),
  ]);

  const MEMBER_ANSWER = { accepted: 'in', declined: 'out', invited: 'none' };
  const GUEST_ANSWERS = new Set(['in', 'out']);
  const rows = [
    ...members.rows.map((r) => ({
      name: firstNameOnly(r.name),
      rsvp: MEMBER_ANSWER[r.status] || 'none',
      kind: 'member',
      reconfirmed: answeredWindow(r.reconfirmed_at, openedAt),
    })),
    ...guests.rows.map((r) => ({
      name: firstNameOnly(r.name),
      typed: r.name,
      // guest_rsvps.status is in | out | none (CHECK constraint, migration 150).
      rsvp: GUEST_ANSWERS.has(r.status) ? r.status : 'none',
      kind: 'guest',
      reconfirmed: answeredWindow(r.reconfirmed_at, openedAt),
      ...(hostGuestId != null && String(r.id) === String(hostGuestId) ? { isHost: true } : {}),
    })),
  ].filter((p) => p.name.length > 0);

  // Yes first, then no, then silent, so the page's most useful line is its first one.
  const RANK = { in: 0, out: 1, none: 2 };
  rows.sort((a, b) => RANK[a.rsvp] - RANK[b.rsvp]);
  return toldApart(rows.slice(0, limit));
}

// Tell the members a guest answered the link.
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

    // An offline host still needs to know somebody answered the link — that is the whole
    // point of sharing it.
    if (isNew && status === 'in') {
      const host = await pool.query('SELECT creator_id, name FROM flocks WHERE id = $1', [link.flock_id]);
      // A plan nobody has kept yet has no account to push to.
      if (host.rows.length && host.rows[0].creator_id != null) {
        // That is verbatim the defect routes/flocks.js built the RSVP digest to
        // stop, and POST /:token/join below was already moved onto it; the guest
        // half of the same link was left behind.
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

// The budget, as the link sees it: coordination only. "3 of 6 answered", the
// three-amount floor, whether it has settled. Never the ceiling on this
// unauthenticated read: the band names nobody, but the page is reachable by
// anyone holding the link, and the group's number is the group's. A guest who
// has answered the plan reads it through POST /:token/me, keyed on their
// server-issued identity, on the terms a member does.
async function guestBudgetSummary(link) {
  if (!link.budget_enabled) return null;
  // The settled count holds the crowd it settled over (routes/budget.js, settledCrowdHolds), as GET
  // /api/budget/:id and POST /:token/me do. Counting who is present now would change isReady when a
  // sharer leaves and not when a skipper does, which on a public page tells anybody with the link
  // which one left.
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

// A plan started on the website, before its host has an account. The plan has no creator and no
// members: its host is a guest row marked is_host, and an account keeps the plan later through
// POST /:token/join. Off unless WEB_PLAN_START is exactly "on".
const WEB_PLAN_TITLE_MAX = 60;
const WEB_PLAN_PLACE_MAX = 80;
const WEB_PLAN_PLACES = 4;
const WEB_PLAN_MAX_DAYS_AHEAD = 60;
const DAY_MS = 24 * 60 * 60 * 1000;
// Counted in web_plan_starts (migration 144), a row for each plan made: keeping a plan or taking
// one down gives nothing back, and a deploy does not hand anybody a fresh allowance.
// Everybody on one bar's Wi-Fi, or one school's, is the same address.
const WEB_PLANS_PER_ADDRESS_PER_HOUR = 30;
const WEB_PLANS_PER_ADDRESS_PER_DAY = 100;
const WEB_PLANS_PER_DAY = 1500;

// flocks.web_ip_hash marks a plan started on the website and holds one of these two words, never
// anything made from an address: members read the whole row (routes/flocks.js selects f.*).
const OPEN_WEB_PLAN = 'web';
const KEPT_WEB_PLAN = 'kept';

const webPlanStartOn = () => process.env.WEB_PLAN_START === 'on';

function requireWebPlanStart(req, res, next) {
  if (!webPlanStartOn()) return res.status(404).json({ error: 'Not found' });
  return next();
}

// What an address is counted under: an IPv4 address whole, mapped into IPv6 or not, and an IPv6
// address by its first four groups, because one connection is handed a whole /64 of those.
function webAddressBucket(ip) {
  let addr = typeof ip === 'string' ? ip.trim().toLowerCase() : '';
  if (addr.includes('%')) addr = addr.slice(0, addr.indexOf('%'));
  if (net.isIPv4(addr)) return addr;
  if (!net.isIPv6(addr)) return 'unknown';
  const dotted = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(addr);
  if (dotted) {
    const [a, b, c, d] = dotted.slice(2).map(Number);
    addr = `${dotted[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = addr.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const gap = tail === undefined ? [] : new Array(Math.max(0, 8 - left.length - right.length)).fill('0');
  const groups = [...left, ...gap, ...right].map((g) => parseInt(g, 16));
  if (groups.length !== 8 || groups.some((g) => !(g >= 0 && g <= 0xffff))) return 'unknown';
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return `${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`;
  }
  return `${groups.slice(0, 4).map((g) => g.toString(16)).join(':')}::/64`;
}

// The bucket is kept as a keyed digest, the one a ban tombstone uses (routes/users.js).
function webAddressHash(ip) {
  const { identityDigest } = require('./users');
  return identityDigest('web-plan-address', webAddressBucket(ip)) || 'unknown';
}

// $1 the address digest. Each *_frees_ms is how long until the oldest start counted leaves its
// window, which is when a full window has room again.
const WEB_PLAN_BUDGET_SQL = `SELECT
    COUNT(*) FILTER (WHERE address_hash = $1 AND created_at > NOW() - INTERVAL '1 hour')::int AS address_hour,
    COUNT(*) FILTER (WHERE address_hash = $1)::int AS address_day,
    COUNT(*)::int AS all_day,
    EXTRACT(EPOCH FROM MIN(created_at) FILTER (WHERE address_hash = $1 AND created_at > NOW() - INTERVAL '1 hour')
            + INTERVAL '1 hour' - NOW()) * 1000 AS address_hour_frees_ms,
    EXTRACT(EPOCH FROM MIN(created_at) FILTER (WHERE address_hash = $1)
            + INTERVAL '1 day' - NOW()) * 1000 AS address_day_frees_ms,
    EXTRACT(EPOCH FROM MIN(created_at) + INTERVAL '1 day' - NOW()) * 1000 AS all_day_frees_ms
  FROM web_plan_starts
 WHERE created_at > NOW() - INTERVAL '1 day'`;

// A US ZIP+4 after its state is nine digits and nobody's phone number, and a typed place is often a
// whole address.
const ZIP_PLUS_FOUR = /\b([A-Z]{2}) (\d{5})-\d{4}\b/g;
const HELLS_KITCHEN = /\bhell['\u2019]?s kitchen\b/gi;
const NAME_CONTACT_MSG = 'A name cannot have a link, a handle or a phone number in it';

// The page shows a place to anybody with the link, and the place id beside it is whatever the caller
// sent, so it takes the full word list and the contact check. The refusal, or null.
function placeProblem(text) {
  if (!text || isListedPlace(text)) return null;
  const words = moderateVenueText(text.replace(HELLS_KITCHEN, 'Kitchen'));
  if (!words.allowed) return { error: VENUE_REJECTED_MESSAGE, moderation: words.reason };
  return readsLikeContact(text.replace(ZIP_PLUS_FOUR, '$1 $2'))
    ? { error: 'A place cannot have a link, a handle or a phone number in it' } : null;
}

// Which limit a reading is over, and the sentence for it, or null.
function webPlanRefusal(used) {
  const ms = (v) => Math.max(1000, Number(v) || 0);
  if (used.address_hour >= WEB_PLANS_PER_ADDRESS_PER_HOUR) {
    const wait = ms(used.address_hour_frees_ms);
    return { ms: wait, error: `${WEB_PLANS_PER_ADDRESS_PER_HOUR} plans have been started from this connection in the last hour. You can start another ${waitPhrase(wait)}.` };
  }
  if (used.address_day >= WEB_PLANS_PER_ADDRESS_PER_DAY) {
    const wait = ms(used.address_day_frees_ms);
    return { ms: wait, error: `${WEB_PLANS_PER_ADDRESS_PER_DAY} plans have been started from this connection in the last day. You can start another ${waitPhrase(wait)}.` };
  }
  if (used.all_day >= WEB_PLANS_PER_DAY) {
    const wait = ms(used.all_day_frees_ms);
    return { ms: wait, error: `A lot of plans have been started here in the last day. You can start yours ${waitPhrase(wait)}.` };
  }
  return null;
}

// The plan a guest token already started, with its live link. The page keeps its token until an
// answer comes back, so a request sent twice is answered with the plan the first one made.
const WEB_PLAN_HELD_SQL = `SELECT f.name, f.event_time, f.venue_name, f.status, gr.name AS host_name,
         (gr.is_host AND f.creator_id IS NULL AND COALESCE(gr.is_hidden, false) = false) AS is_open_host,
         (SELECT il.token FROM flock_invite_links il
           WHERE il.flock_id = f.id AND il.revoked = false AND il.expires_at > NOW()
           ORDER BY il.created_at DESC LIMIT 1) AS token
    FROM guest_rsvps gr
    JOIN flocks f ON f.id = gr.flock_id
   WHERE gr.guest_token = $1`;

// The link is /w/<token>: the same guest page as /i/<token>, on a path the iPhone app does not
// claim, so it opens in a browser while no account answers for the plan.
function webPlanAnswer(plan, token, hostName, guestToken) {
  return {
    token,
    url: `${inviteBase()}/w/${token}`,
    guestToken,
    flock: {
      name: plan.name,
      when: plan.event_time || null,
      chosenVenue: plan.venue_name || null,
      status: plan.status,
    },
    host: firstNameOnly(hostName),
    unclaimed: true,
  };
}

// What is wrong with a time for a plan on the website, as a sentence, or null.
function webPlanTimeProblem(eventTime) {
  const at = new Date(eventTime).getTime();
  if (at <= Date.now()) return 'Pick a time that has not passed';
  if (at > Date.now() + WEB_PLAN_MAX_DAYS_AHEAD * DAY_MS) return `Pick a time in the next ${WEB_PLAN_MAX_DAYS_AHEAD} days`;
  return null;
}

// POST /api/guest — { name, title, eventTime, venue?: { placeId?, name, address? },
//   otherPlaces?: [{ placeId?, name }], guestToken }
// One place is where the plan goes. Two or more are put up for the vote and none is picked.
router.post('/',
  requireWebPlanStart,
  [
    freeText(body('name'), 'name').isLength({ min: 1, max: 60 }).withMessage('Tell them who you are')
      .custom((v) => !readsLikeContact(v)).withMessage(NAME_CONTACT_MSG),
    freeText(body('title'), 'plan name').isLength({ min: 1 }).withMessage('Give the plan a name')
      .isLength({ max: WEB_PLAN_TITLE_MAX }).withMessage(`Plan name is too long (${WEB_PLAN_TITLE_MAX} characters max)`)
      .custom((v) => !readsLikeContact(v)).withMessage('A plan name cannot have a link, a handle or a phone number in it'),
    eventTimeField(body('eventTime').exists({ values: 'falsy' }).withMessage('Pick a day and a time')),
    body('venue').optional({ values: 'null' })
      .custom((v) => typeof v === 'object' && !Array.isArray(v)).withMessage('Invalid place'),
    scalarOnly(body('venue.placeId').optional({ values: 'falsy' }), 'place id').trim().custom(isPlaceIdShaped).withMessage('Invalid place id'),
    freeText(body('venue.name').optional(), 'place name')
      .isLength({ max: WEB_PLAN_PLACE_MAX }).withMessage(`Place name is too long (${WEB_PLAN_PLACE_MAX} characters max)`),
    freeText(body('venue.address').optional(), 'place address').isLength({ max: VENUE_ADDRESS_MAX }).withMessage('Place address is too long'),
    body('otherPlaces').optional({ values: 'null' })
      .custom((v) => Array.isArray(v)).withMessage('Invalid place')
      .bail()
      .custom((v, { req }) => v.length + (req.body.venue ? 1 : 0) <= WEB_PLAN_PLACES)
      .withMessage(`A plan can start with up to ${WEB_PLAN_PLACES} places`),
    scalarOnly(body('otherPlaces.*.placeId').optional({ values: 'falsy' }), 'place id').trim().custom(isPlaceIdShaped).withMessage('Invalid place id'),
    freeText(body('otherPlaces.*.name').optional(), 'place name')
      .isLength({ max: WEB_PLAN_PLACE_MAX }).withMessage(`Place name is too long (${WEB_PLAN_PLACE_MAX} characters max)`),
    // guest_rsvps.guest_token is a UUID column, and the page mints it.
    scalarOnly(body('guestToken'), 'guest token').isUUID().withMessage('Invalid guest token'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });

      const { name, title, eventTime, guestToken } = req.body;
      const venue = req.body.venue || null;
      const given = [...(venue ? [venue] : []), ...(req.body.otherPlaces || [])];
      if (given.some((p) => !p || !p.name)) return res.status(400).json({ error: 'Invalid place' });
      const places = distinctPlaces(given.map((p) => ({ name: p.name, placeId: p.placeId || listedIdFor(p.name) })));
      const pinned = places.length === 1 ? places[0] : null;
      const venueAddress = venue && venue.address ? venue.address : null;

      const badTime = webPlanTimeProblem(eventTime);
      if (badTime) return res.status(400).json({ error: badTime });

      if (rejectIfProfane(res, name)) return;
      if (rejectIfProfane(res, title)) return;
      const badPlace = [...given.map((p) => p.name), venueAddress].map(placeProblem).find(Boolean);
      if (badPlace) return res.status(400).json(badPlace);

      const addressHash = webAddressHash(req.ip);
      const client = await pool.connect();
      let made = null;
      let held = null;
      let refusal = null;
      try {
        await client.query('BEGIN');
        // One at a time, so the counts below are the counts the insert commits against.
        await client.query("SELECT pg_advisory_xact_lock(hashtext('web_plan_start'))");
        held = (await client.query(WEB_PLAN_HELD_SQL, [guestToken])).rows[0] || null;
        if (!held) {
          refusal = webPlanRefusal((await client.query(WEB_PLAN_BUDGET_SQL, [addressHash])).rows[0]);
        }
        if (held || refusal) {
          await client.query('ROLLBACK');
        } else {
          const plan = await client.query(
            `INSERT INTO flocks (name, venue_name, venue_address, venue_id, event_time, web_ip_hash)
             VALUES ($1, $2, $3, $4, $5, $6)
             RETURNING id, name, event_time, venue_name, status`,
            [title, pinned && pinned.name, pinned && venueAddress, pinned && pinned.placeId, eventTime, OPEN_WEB_PLAN]
          );
          await client.query('INSERT INTO web_plan_starts (address_hash) VALUES ($1)', [addressHash]);
          const hostRow = await client.query(
            `INSERT INTO guest_rsvps (flock_id, name, status, guest_token, is_host)
             VALUES ($1, $2, 'in', $3, TRUE) RETURNING id`,
            [plan.rows[0].id, name, guestToken]
          );
          if (places.length > 1) {
            await putUpHostPlaces((q, p) => client.query(q, p), plan.rows[0].id, hostRow.rows[0].id, places);
          } else if (pinned) {
            await voteForOwnPlace((q, p) => client.query(q, p), plan.rows[0].id);
          }
          const minted = await client.query(
            `INSERT INTO flock_invite_links (token, flock_id, expires_at)
             SELECT $1, f.id, ${LINK_EXPIRES_AT_SQL}
               FROM flocks f WHERE f.id = $2
             RETURNING token`,
            [newLinkToken(), plan.rows[0].id]
          );
          await client.query('COMMIT');
          made = { plan: plan.rows[0], token: minted.rows[0].token };
        }
      } catch (txErr) {
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }

      if (refusal) return res.status(429).json(refusalBody(res, refusal.ms, refusal.error));
      if (held) {
        if (!held.is_open_host || !held.token) {
          return res.status(409).json({ error: 'That did not go through. Reload the page and start again.' });
        }
        return res.json(webPlanAnswer(held, held.token, held.host_name, guestToken));
      }
      console.log('[Web plan] started plan', made.plan.id);
      return res.status(201).json(webPlanAnswer(made.plan, made.token, name, guestToken));
    } catch (err) {
      console.error('Web plan start error:', err);
      if (!res.headersSent) res.status(500).json({ error: 'Could not start this plan' });
    }
  }
);

// GET /:token is public and stays public: the link is the credential.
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

      // A failed lookup here fails the request rather than falling back to the unfiltered
      // page.
      const viewerId = await viewerFrom(req);
      const [hiddenIds, hostBlocked] = viewerId
        ? await Promise.all([
          getInvisibleUserIds(viewerId),
          link.creator_id == null ? false : isBlockedBetween(viewerId, link.creator_id),
        ])
        : [[], false];

      const [tallies, going, people, budget, reconfirm] = await Promise.all([
        guestTalliesWeighted(link.flock_id),
        pool.query(
          `SELECT
             (SELECT COUNT(*) FROM flock_members WHERE flock_id = $1 AND status = 'accepted')::int AS members,
             (SELECT COUNT(*) FROM guest_rsvps WHERE flock_id = $1 AND status = 'in' AND COALESCE(is_hidden, false) = false)::int AS guests,
             (SELECT COUNT(*) FROM guest_rsvps WHERE flock_id = $1 AND status <> 'none')::int AS guest_rows`,
          [link.flock_id]
        ),
        rosterFor(link.flock_id, link.reconfirm_opened_at || null, hiddenIds,
          link.unclaimed === true ? link.host_guest_id : null,
          link.from_web === true ? WEB_PLAN_ROWS_CAP : ROSTER_LIMIT),
        guestBudgetSummary(link),
        // Only asked once a window has been opened; a plan that has never
        // had one costs nothing here.
        link.reconfirm_opened_at ? reconfirmState((q, p) => pool.query(q, p), link.flock_id) : null,
      ]);
      const { pick, venues } = await withDeals(tallies, link.venue_id);

      res.json({
        flock: {
          name: link.name,
          // event_time is the full timestamp; the page formats day + time
          // in the guest's own locale.
          when: link.event_time || null,
          chosenVenue: link.venue_name || null,
          status: link.status,
          // On every week: { day, time } on the plan's own clock, or null for once.
          weekly: weeklyClock(link.event_at, link.web_weekly_zone),
          ...pick,
        },
        // First name only — the host invited these people, but the page is reachable by
        // anyone with the link, so keep it minimal.
        host: hostBlocked ? '' : firstNameOnly(link.host_name),
        // Started on the website and not yet kept by an account: nobody can join it in the app.
        unclaimed: link.unclaimed === true,
        going: going.rows[0].members + going.rows[0].guests,
        // A guest RSVP is NOT capped by this: guests have their own ceiling
        // and their own table, so the answer section below the join band keeps
        // working on a full plan and the page stays free of dead ends.
        full: going.rows[0].members >= LINK_JOIN_MEMBER_CAP,
        // Counts every row, hidden included, because that is what the RSVP door counts. One who has
        // not answered for this date yet has a row to answer on.
        guestsFull: going.rows[0].guest_rows >= rowsCapOf(link),
        // Who those people are, and what each of them said.
        people: reconfirm && reconfirm.open ? people : people.map((p) => ({ ...p, reconfirmed: false })),
        venues,
        // The budget as a count (see guestBudgetSummary), or null when the
        // plan is not matching budgets.
        budget,
        // The night-of window while it is open: { open, deadline, count, total }.
        reconfirm: reconfirm && reconfirm.open ? reconfirm : null,
      });
    } catch (err) {
      console.error('Guest preview error:', err);
      res.status(500).json({ error: 'Could not load this invite' });
    }
  }
);

// POST /api/guest/:token/rsvp — { name, status, guestToken?, when? }, `when` the date on the page
router.post('/:token/rsvp',
  [
    param('token').trim().isLength({ min: LINK_TOKEN_PARAM_MIN, max: LINK_TOKEN_PARAM_MAX }),
    // 60 is the guest_rsvps.name column's width, so a longer name is a 400 here and not a database
    // error.
    freeText(body('name'), 'name').isLength({ min: 1, max: 60 }).withMessage('Tell them who you are'),
    // guest_rsvps.status also holds 'none', which only the weekly sweep writes.
    scalarOnly(body('status'), 'RSVP').isIn(['in', 'out']).withMessage('RSVP must be in or out'),
    // isUUID() accepts a one-element array too, and guest_rsvps.guest_token is
    // a UUID column: '{9d3f...}' is 22P02, i.e. another unauthenticated 500.
    scalarOnly(body('guestToken').optional({ values: 'null' }), 'guest token').isUUID(),
    eventTimeField(body('when').optional({ values: 'null' })),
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

      const { name, status, guestToken, when } = req.body;
      // The page may have been open since the week before.
      if (when && link.web_weekly_zone && Math.abs(new Date(when) - link.event_at) >= OTHER_WEEK_MS) {
        return res.status(409).json({ error: 'This plan has moved to another week. Answer for the new date.' });
      }

      if (rejectIfProfane(res, name)) return;

      // Returning guest updates their RSVP; new guest gets a fresh identity.
      if (guestToken) {
        const existing = await pool.query(
          // `id` is selected for the per-guest budget below — it is the identity the
          // counter is keyed on, because a uuid has many spellings and a row id has one.
          `SELECT id, name, status, COALESCE(is_hidden, false) AS is_hidden
           FROM guest_rsvps WHERE guest_token = $1 AND flock_id = $2`,
          [guestToken, link.flock_id]
        );
        // Asked here and again under the lock below, with the same words.
        const refuseHidden = async () => res.status(403).json(
          (await retiredOnJoin(link.flock_id, guestToken)) || { error: 'This RSVP was removed and cannot be edited' }
        );
        if (existing.rows.length && existing.rows[0].is_hidden) {
          return refuseHidden();
        }

        if (existing.rows.length) {
          // Only now — the row is confirmed, so the budget's key space is
          // bounded by rows that exist rather than by tokens a caller invented.
          if (!allowGuestAction(existing.rows[0].id)) {
            // GUEST_ACTIONS_PER_HOUR over a fixed hour.
            const ms = guestActionRetryMs(existing.rows[0].id);
            return res.status(429).json(refusalBody(res, ms,
              `You have changed this RSVP a lot in the last hour. You can change it again ${waitPhrase(ms)}.`));
          }
          if (await nameIsTakenDown((q, p) => pool.query(q, p), link.flock_id, name)) {
            return res.status(403).json({ error: 'That name cannot be used on this flock. Try a different one.' });
          }
          if (existing.rows[0].name !== name && readsLikeContact(name)) return res.status(400).json({ error: NAME_CONTACT_MSG });
          if (existing.rows[0].name !== name
              && await nameInUse((q, p) => pool.query(q, p), link.flock_id, name, existing.rows[0].id)) {
            return res.status(409).json({
              error: 'Someone already answered as that name. Open the link on the device you used, or add a last initial.',
              nameTaken: true,
            });
          }
        }

        // The plan's row first, then the guest's own: the order every guest write here takes. A
        // settle reads the amounts and the answers in separate statements under that row lock, so
        // an edit without it could land between them and publish a number over somebody who cannot
        // pay it.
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
                /* $2 is cast in both places, and it has to be. */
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
          // A guest's vote counts only while they are in (both tallies read gr.status =
          // 'in'), so a guest with a vote who changes their answer moves the standings.
          if (prior && prior.status !== status && upd.rows[0].voted_venue) {
            await broadcastGuestVote(req.app.get('io'), link.flock_id, upd.rows[0].voted_venue);
          }
          // A guest going from in to out can be what a budget was waiting on: the members may all
          // have answered already. The same settle as routes/budget.js, under the same lock. It
          // runs after the COMMIT, in its own transaction, because raising the key share held above
          // to the settle's row lock would deadlock against another guest's edit. Never throws.
          if (prior && prior.status === 'in' && status === 'out') {
            await settleAfterPopulationChange(req.app.get('io'), link.flock_id);
          }
          return res.json({ guestToken: upd.rows[0].guest_token, status });
        }
      }

      // Everything below creates a NEW guest identity.
      if (readsLikeContact(name)) return res.status(400).json({ error: NAME_CONTACT_MSG });
      if (!allowNewGuest(req.ip, link.flock_id)) {
        // NEW_GUEST_WINDOW_MS is an hour, and "later" was doing the work of
        // saying so. Nobody guesses an hour from "later".
        const ms = newGuestRetryMs(req.ip, link.flock_id);
        return res.status(429).json(refusalBody(res, ms,
          `${NEW_GUESTS_PER_IP_PER_FLOCK} people have already RSVPed to this plan from this connection in the last hour. You can add another name ${waitPhrase(ms)}.`));
      }

      // Cap guests per flock so a leaked link can't flood a plan.
      const client = await pool.connect();
      let ins;
      let blockedByTakedown = false;
      let nameTaken = false;
      let planOver = false;
      // The identity the page minted for this answer, when it sent one that no
      // row on this plan holds yet (the returning-guest path above found none).
      let pageToken = guestToken || null;
      let replay = null;
      // The row of somebody back on a weekly plan (ANSWER_AGAIN_SQL).
      let again = null;
      try {
        await client.query('BEGIN');
        await client.query("SELECT pg_advisory_xact_lock(hashtext('guest_rsvp:' || $1::text))", [String(link.flock_id)]);

        // The page now mints the identity, keeps it until an answer comes back, and sends
        // it with the first answer (website/GuestInvite.js), and the row is keyed on it.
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
            return res.status(403).json(
              (await retiredOnJoin(link.flock_id, replay.guest_token)) || { error: 'This RSVP was removed and cannot be edited' }
            );
          }
          return res.json({ guestToken: replay.guest_token, status: replay.status });
        }
        // Then the plan's row, the order the vote below takes: this route's own lock, the plan's
        // key share, then the row it writes. A plan deleted first leaves no row to lock, so the
        // insert writes nothing and the answer is the 409 a closed plan gets. A key share conflicts
        // only with the FOR UPDATE that deletes, joins, bills and settles take, and none of those
        // takes guest_rsvp:, so there is no cycle.
        await client.query(VOTE_PLAN_LOCK_SQL, [link.flock_id]);

        const count = await client.query('SELECT COUNT(*)::int AS n FROM guest_rsvps WHERE flock_id = $1', [link.flock_id]);
        // Only a plan no account has kept can be weekly. Somebody back on one takes no new row, so
        // the cap does not turn them away.
        if (link.unclaimed === true && !(await nameIsTakenDown((q, p) => client.query(q, p), link.flock_id, name))) {
          again = (await client.query(ANSWER_AGAIN_SQL,
            [link.flock_id, name, status, pageToken, normalizeGuestName(name)])).rows[0] || null;
        }
        if (!again && count.rows[0].n >= rowsCapOf(link)) {
          await client.query('ROLLBACK');
          // A 429 tells the guest to wait, and waiting never helps.
          return res.status(409).json({
            error: link.unclaimed === true
              ? 'This plan already has as many answers as it can take.'
              : 'This plan already has as many guests as it can take. Ask whoever sent the link to add you in the app.',
            guestCapReached: true,
          });
        }

        // Hiding a guest RSVP was a one-request bypass: the 403 above only
        // guards the path where the guest presents their original guestToken,
        // and nothing forces them to. Dropping the token fell straight through
        // to this INSERT, minting a fresh row with a fresh guest_token and the
        // SAME abusive display name — which is then broadcast live to every
        // member of the flock again. The name is the reported content here, so
        // a moderator who removed it had removed nothing.
        const revoked = !again && await nameIsTakenDown((q, p) => client.query(q, p), link.flock_id, name);
        const taken = !again && !revoked && await nameInUse((q, p) => client.query(q, p), link.flock_id, name);
        if (again) {
          ins = { rows: [again] };
          await client.query('COMMIT');
        } else if (revoked) {
          blockedByTakedown = true;
          await client.query('ROLLBACK');
        } else if (taken) {
          nameTaken = true;
          await client.query('ROLLBACK');
        } else {
          // flockIsOver read the plan on the pool a moment ago; a cancel landing since
          // then would seat a guest on a finished plan, and announce them to the roster.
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

      if (nameTaken) {
        return res.status(409).json({
          code: 'NAME_TAKEN',
          error: 'Someone already answered as that name. Open the link on the device you used, or add a last initial.',
          nameTaken: true,
        });
      }
      if (blockedByTakedown) {
        return res.status(403).json({ error: 'That name cannot be used on this flock. Try a different one.' });
      }

      // The row has committed, and the reply is what carries its identity to the page.
      res.status(201).json({ guestToken: ins.rows[0].guest_token, status });

      // Let members see the RSVP land in real time.
      if (!ins.rows[0].is_hidden) {
        await announceGuestRsvp(req, link, { guestId: ins.rows[0].id, name, status, isNew: true });
      }
    } catch (err) {
      console.error('Guest RSVP error:', err);
      if (!res.headersSent) res.status(500).json({ error: 'Could not save your RSVP' });
    }
  }
);

// POST /api/guest/:token/vote — { guestToken, venueName } -> updated tallies. With `place` instead
// of venueName the guest puts a place up in their own words and votes for it, and the answer's
// venueName is what the plan calls it.
router.post('/:token/vote',
  [
    param('token').trim().isLength({ min: LINK_TOKEN_PARAM_MIN, max: LINK_TOKEN_PARAM_MAX }),
    scalarOnly(body('guestToken'), 'guest token').isUUID().withMessage('RSVP first, then vote'),
    freeText(body('place').optional(), 'place name').isLength({ min: 1 }).withMessage('Type a place first')
      .isLength({ max: WEB_PLAN_PLACE_MAX }).withMessage(`Place name is too long (${WEB_PLAN_PLACE_MAX} characters max)`),
    // venueName is compared against three tables and then written to a
    // VARCHAR(255); as an array it reached all four as a Postgres array literal.
    scalarOnly(body('venueName').if((_, { req }) => req.body.place === undefined), 'venue')
      .trim().isLength({ min: 1, max: 255 }).withMessage('Pick a venue'),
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
      // A place locked in closes the vote here too (votingClosedFor in routes/venues.js).
      const locked = votingClosedFor(link.status);
      if (locked) return res.status(409).json({ code: 'LOCKED', error: locked });

      const { guestToken, place } = req.body;
      let { venueName } = req.body;

      const guest = await pool.query(
        `SELECT id, status FROM guest_rsvps
         WHERE guest_token = $1 AND flock_id = $2 AND COALESCE(is_hidden, false) = false`,
        [guestToken, link.flock_id]
      );
      if (!guest.rows.length) {
        return res.status(403).json((await retiredOnJoin(link.flock_id, guestToken)) || { error: 'RSVP first, then vote' });
      }
      const guestId = guest.rows[0].id;
      // A vote is for somebody who is going, so a guest who said out is refused, in the budget
      // route's words and code, and the page can say why.
      if (guest.rows[0].status !== 'in') {
        return res.status(409).json({
          code: 'NOT_IN',
          error: "Say you're in first. The vote only counts people who are going.",
        });
      }

      const badPlace = placeProblem(place);
      if (badPlace) return res.status(400).json(badPlace);

      // Before the confirmation the key would be a caller-invented UUID; after it, the
      // key space is bounded by rows that exist and the key itself has exactly one
      // spelling.
      if (!allowGuestAction(guestId)) {
        const ms = guestActionRetryMs(guestId);
        return res.status(429).json(refusalBody(res, ms,
          `You have voted a lot in the last hour. You can vote again ${waitPhrase(ms)}.`));
      }

      let unchanged = false;
      if (!place) {
        // A vote is for a place the plan has. A new one comes as `place`, screened above.
        const known = await pool.query(
          `SELECT 1 FROM venue_votes WHERE flock_id = $1 AND venue_name = $2
           UNION SELECT 1 FROM guest_votes WHERE flock_id = $1 AND venue_name = $2
           UNION SELECT 1 FROM ${PLACES_UP} WHERE vo.flock_id = $1 AND vo.venue_name = $2
           UNION SELECT 1 FROM flocks WHERE id = $1 AND venue_name = $2 LIMIT 1`,
          [link.flock_id, venueName]
        );
        if (!known.rows.length) return res.status(400).json({ error: 'That venue is not in this flock' });

        // One vote per guest per flock — the same model member voting follows in
        // routes/venues.js. This was an INSERT ... DO NOTHING that
        // never cleared the guest's previous pick, so a single guest could vote
        // for every venue in the flock one after another and inflate all of them.
        const current = await pool.query(
          `SELECT COUNT(*)::int AS n,
                  COUNT(*) FILTER (WHERE venue_name = $3)::int AS same
           FROM guest_votes WHERE flock_id = $1 AND guest_rsvp_id = $2`,
          [link.flock_id, guestId, venueName]
        );
        const cur = current.rows[0];
        unchanged = !!cur && cur.n === 1 && cur.same === 1;
      }
      let planOver = false;
      let lockedNow = null;
      let noRoom = false;

      if (!unchanged) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await client.query("SELECT pg_advisory_xact_lock(hashtext('guest_vote:' || $1::text))", [String(guestId)]);
          // Then the plan's row, before any vote row, the order the member votes take
          // (VOTE_WRITE_LOCK_SQL in routes/venues.js has why). A plan delete locks the plan and
          // cascades through its votes, so the other order deadlocks. A plan deleted while this
          // waits leaves no row, and the insert below writes nothing.
          await client.query(VOTE_WRITE_LOCK_SQL, [link.flock_id]);
          if (place) {
            venueName = await putUpGuestPlace((q, p) => client.query(q, p), link.flock_id, guestId, place, listedIdFor(place));
            noRoom = !venueName;
          }
          await client.query(
            'DELETE FROM guest_votes WHERE flock_id = $1 AND guest_rsvp_id = $2 AND venue_name <> $3',
            [link.flock_id, guestId, venueName]
          );
          // Written only while the plan is open, like the RSVP above: the check ran on
          // the pool, the write reads the status itself.
          const voted = noRoom ? null : await client.query(
            `INSERT INTO guest_votes (flock_id, guest_rsvp_id, venue_name)
             SELECT $1::int, $2::int, $3::text
              WHERE EXISTS (SELECT 1 FROM flocks WHERE id = $1::int AND status NOT IN ('completed', 'cancelled', 'confirmed', 'locked'))
             ON CONFLICT (flock_id, guest_rsvp_id, venue_name) DO NOTHING`,
            [link.flock_id, guestId, venueName]
          );
          if (noRoom) {
            await client.query('ROLLBACK');
          } else if (voted.rowCount === 0) {
            const now = await client.query('SELECT status FROM flocks WHERE id = $1', [link.flock_id]);
            const st = now.rows[0] && now.rows[0].status;
            if (!now.rows[0] || st === 'completed' || st === 'cancelled') {
              // The DELETE above goes back with it: a closed plan keeps the
              // vote the guest had.
              planOver = true;
              await client.query('ROLLBACK');
            } else if (votingClosedFor(st)) {
              // Locked in while this waited: the vote the guest had stays too.
              lockedNow = votingClosedFor(st);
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
      if (lockedNow) return res.status(409).json({ code: 'LOCKED', error: lockedNow });
      if (noRoom) return res.status(409).json({ error: 'There is no room for another place on this plan. Vote for one that is up.' });

      const { venues } = await withDeals(await guestTalliesWeighted(link.flock_id));

      // The GUEST gets counts only (guestTalliesWeighted) — no voter identities ever
      // cross onto the public link surface. The MEMBERS get the same `new_vote`
      // payload a member vote produces, fanned out to their personal rooms, so
      // a guest answering the link reaches them wherever they are in the app
      // and their tally arrives complete rather than needing a refetch. One
      // implementation of that tally, in the file that owns it — see
      // broadcastGuestVote in routes/venues.js.
      if (!unchanged) {
        await broadcastGuestVote(req.app.get('io'), link.flock_id, venueName);
      }

      // The guest still gets the live tally back either way — their client asked
      // what the standings are, and "you already voted for this" is not an error.
      res.status(201).json(place ? { venues, venueName } : { venues });
    } catch (err) {
      console.error('Guest vote error:', err);
      res.status(500).json({ error: 'Could not save your vote' });
    }
  }
);

// A guest's budget answer counts as a member's does: the same MIN, three-amount floor and one-time
// settle (routes/budget.js settleIfComplete), and the same message to the room.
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
      if (!guest.rows.length) {
        return res.status(403).json((await retiredOnJoin(link.flock_id, guestToken)) || { error: 'RSVP first, then answer the budget' });
      }
      const guestId = guest.rows[0].id;
      if (guest.rows[0].status !== 'in') {
        return res.status(409).json({
          code: 'NOT_IN',
          error: "Say you're in first. The budget only counts people who are going.",
        });
      }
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

// A POST that reads, because the guest token is a credential and does not go in a URL. It answers
// the guest's own budget row and, once the budget has settled, the group's banded number on the
// terms a member reads it (three member sharers), and only for a visible 'in' answer.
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
        return res.status(403).json((await retiredOnJoin(link.flock_id, req.body.guestToken)) || { error: 'RSVP first' });
      }
      const g = guest.rows[0];
      if (!allowGuestRead(g.id)) {
        const ms = guestReadRetryMs(g.id);
        return res.status(429).json(refusalBody(res, ms, `Reloading a lot. Try again ${waitPhrase(ms)}.`));
      }

      let budget = null;
      if (link.budget_enabled) {
        // One statement, one snapshot for the open budget's counts and the lock.
        const counts = await pool.query(
          `SELECT COUNT(*) AS total_submissions,
                  COUNT(*) FILTER (WHERE skipped = false AND bm.id IS NOT NULL) AS non_skip_count,
                  (SELECT budget_locked FROM flocks WHERE id = $1) AS budget_locked,
                  (SELECT budget_ceiling FROM flocks WHERE id = $1) AS budget_ceiling
             FROM ${PRESENT_ANSWERS} WHERE bs.flock_id = $1`,
          [link.flock_id]
        );
        const row = (counts.rows && counts.rows[0]) || {};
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

      const windowOpen = !!(reconfirm && reconfirm.open);
      res.json({
        name: g.name,
        status: g.status,
        vote: await guestVoteOf(g.id),
        // The person who started this plan on the website, on the device that started it.
        isHost: link.unclaimed === true && link.host_guest_id != null && g.id === link.host_guest_id,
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

async function guestVoteOf(guestId) {
  const own = await pool.query('SELECT venue_name FROM guest_votes WHERE guest_rsvp_id = $1 ORDER BY id DESC LIMIT 1', [guestId]);
  return own.rows.length > 0 ? own.rows[0].venue_name : null;
}

// The guest row of whoever started a plan on the website, when this token is theirs, or null. Once
// an account keeps the plan its creator changes it in the app, through PUT /api/flocks/:id.
async function hostRowId(link, guestToken) {
  if (link.unclaimed !== true || link.host_guest_id == null) return null;
  const host = await pool.query(
    'SELECT id FROM guest_rsvps WHERE id = $1 AND guest_token = $2 AND COALESCE(is_hidden, false) = false',
    [link.host_guest_id, guestToken]
  );
  return host.rows.length > 0 ? host.rows[0].id : null;
}

const NOT_HOST = { code: 'NOT_HOST', error: 'Only the person who started this plan can change that.' };
const PLAN_OVER = { error: 'This plan is over. Start a new one.' };

// Whether the host may write again this hour. False means the refusal has been sent.
function hostMayChange(res, hostId) {
  if (allowGuestAction(hostId)) return true;
  const ms = guestActionRetryMs(hostId);
  res.status(429).json(refusalBody(res, ms,
    `You have changed this a lot in the last hour. You can change it again ${waitPhrase(ms)}.`));
  return false;
}

const NOT_REMOVED = {
  gone: [400, { error: 'That place is not up on this plan' }],
  locked: [409, { error: 'That place is locked in. Open the vote again first.' }],
};

// One change to a plan whose row this transaction holds. Resolves to the refusal, or null.
async function changeWebPlan(run, flockId, hostId, held, { eventTime, place, newPlace, remove, change }) {
  if (change === 'off') {
    await run("UPDATE flocks SET status = 'cancelled', web_weekly_zone = NULL, updated_at = NOW() WHERE id = $1", [flockId]);
    return null;
  }
  const skip = change === 'skip';
  const at = skip
    ? held.web_weekly_zone && nextWeeklyTime(held.event_at, held.web_weekly_zone)
    : eventTime !== undefined && new Date(eventTime);
  if (skip && !at) return [409, { error: 'This plan is on once, so there is no next week to move it to.' }];
  const badTime = at ? webPlanTimeProblem(at) : null;
  if (badTime) return [400, { error: badTime }];

  const otherWeek = !!at && !!held.web_weekly_zone && Math.abs(at - held.event_at) >= OTHER_WEEK_MS;
  if (newPlace && !skip) {
    if (!(await moveToPlace(run, flockId, hostId, newPlace, listedIdFor(newPlace)))) {
      return [409, { error: 'There is no room for another place on this plan. Remove one first.' }];
    }
  } else if (place && !skip) {
    if (!(await lockPlace(run, flockId, place))) return NOT_REMOVED.gone;
  } else {
    const kept = remove && !skip ? await dropPlace(run, flockId, hostId, remove) : null;
    if (kept) return NOT_REMOVED[kept];
    if (place === null || otherWeek) await unlockPlace(run, flockId);
  }
  if (otherWeek) await toOtherWeek(run, flockId, at);
  else if (at) await moveTime(run, flockId, at.toISOString());
  return null;
}

// The host of a plan started on the website changes it from its link: { eventTime }, { place } to
// lock one of its places in or { place: null } to open the vote again, { newPlace } for one in the
// host's own words, { remove } to take one off, { change: 'skip', when } for a weekly plan that is
// not on that date, or { change: 'off' }.
router.post('/:token/plan',
  [
    param('token').trim().isLength({ min: LINK_TOKEN_PARAM_MIN, max: LINK_TOKEN_PARAM_MAX }),
    scalarOnly(body('guestToken'), 'guest token').isUUID(),
    eventTimeField(body('eventTime').optional()),
    scalarOnly(body('place').optional({ values: 'null' }), 'place')
      .trim().isLength({ min: 1, max: 255 }).withMessage('Pick a place'),
    freeText(body('newPlace').optional(), 'place name').isLength({ min: 1 }).withMessage('Type a place first')
      .isLength({ max: WEB_PLAN_PLACE_MAX }).withMessage(`Place name is too long (${WEB_PLAN_PLACE_MAX} characters max)`),
    scalarOnly(body('remove').optional(), 'place').trim().isLength({ min: 1, max: 255 }).withMessage('Pick a place'),
    scalarOnly(body('change').optional(), 'change').isIn(['skip', 'off']),
    eventTimeField(body('when').optional()),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });
      const { guestToken, eventTime, place, newPlace, remove, change, when } = req.body;
      const places = [place, newPlace, remove].filter((p) => p !== undefined).length;
      if (eventTime === undefined && places === 0 && !change) {
        return res.status(400).json({ error: 'Pick what to change first' });
      }
      if (places > 1) return res.status(400).json({ error: 'Change one place at a time' });

      const link = await resolveLink(req.params.token);
      if (!link) return res.status(404).json({ error: 'This invite link is no longer active' });
      if (flockIsOver(link)) return res.status(409).json(PLAN_OVER);
      const hostId = await hostRowId(link, guestToken);
      if (hostId === null) return res.status(403).json(NOT_HOST);
      const badPlace = placeProblem(newPlace);
      if (badPlace) return res.status(400).json(badPlace);
      if (!hostMayChange(res, hostId)) return;

      const client = await pool.connect();
      const run = (q, p) => client.query(q, p);
      let refused = null;
      let plan = null;
      try {
        await run('BEGIN');
        // The plan's row before any other, the order the votes and answers take. A vote being
        // written lands before this, and one that comes after sees the place locked.
        const held = (await run(
          `SELECT web_weekly_zone, (event_time AT TIME ZONE 'UTC') AS event_at FROM flocks
            WHERE id = $1 AND creator_id IS NULL AND status NOT IN ('completed', 'cancelled')
            FOR UPDATE`,
          [link.flock_id]
        )).rows[0];
        // Skipped already, by a tap whose answer never came back: the plan is answered as it stands.
        const skipped = change === 'skip' && when !== undefined && held && held.web_weekly_zone
          && new Date(when).getTime() !== held.event_at.getTime();
        if (!held) refused = [409, PLAN_OVER];
        else if (!skipped) {
          refused = await changeWebPlan(run, link.flock_id, hostId, held, { eventTime, place, newPlace, remove, change });
        }
        if (refused) {
          await run('ROLLBACK');
        } else {
          // It counts as the host being about, which is what keeps a repeat going.
          await run(
            'UPDATE guest_rsvps SET updated_at = NOW() WHERE id = $1 AND COALESCE(is_hidden, false) = false',
            [hostId]
          );
          plan = (await run(
            `SELECT status, venue_name, venue_id, web_weekly_zone, (event_time AT TIME ZONE 'UTC') AS event_at
               FROM flocks WHERE id = $1`,
            [link.flock_id]
          )).rows[0];
          await run('COMMIT');
        }
      } catch (txErr) {
        await client.query('ROLLBACK').catch(() => {});
        throw txErr;
      } finally {
        client.release();
      }
      if (refused) return res.status(refused[0]).json(refused[1]);

      console.log(`[Web plan] plan ${link.flock_id} changed by its host: ${change || [
        eventTime !== undefined ? 'time' : '',
        newPlace ? 'new place' : remove ? 'place removed' : place ? 'place' : place === null ? 'vote open' : '',
      ].filter(Boolean).join(', ')}`);
      // It is saved, so a read that fails here only leaves the page to read the plan again.
      const now = await Promise.all([
        guestTalliesWeighted(link.flock_id).then((tallies) => withDeals(tallies, plan.venue_id)),
        guestVoteOf(hostId),
      ]).catch((err) => {
        console.error('Web plan read after a change failed:', err.message);
        return null;
      });
      res.json({
        flock: {
          when: plan.event_at || null,
          chosenVenue: plan.venue_name || null,
          status: plan.status,
          weekly: weeklyClock(plan.event_at, plan.web_weekly_zone),
          ...(now && now[0].pick),
        },
        ...(now && { venues: now[0].venues, vote: now[1] }),
      });
    } catch (err) {
      console.error('Web plan change error:', err);
      if (!res.headersSent) res.status(500).json({ error: 'Could not save that' });
    }
  }
);

// The host of a plan started on the website says whether it is on every week. The repeat belongs to
// a plan no account has kept: services/flockSweep.js moves it, in the zone the host's browser named.
router.post('/:token/weekly',
  [
    param('token').trim().isLength({ min: LINK_TOKEN_PARAM_MIN, max: LINK_TOKEN_PARAM_MAX }),
    scalarOnly(body('guestToken'), 'guest token').isUUID(),
    scalarOnly(body('weekly'), 'repeat').isBoolean().toBoolean(),
    scalarOnly(body('zone').optional({ values: 'null' }), 'time zone')
      .custom((v) => validTimeZone(v) !== null).withMessage('Invalid time zone'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ error: errors.array()[0].msg });
      const { guestToken, weekly, zone } = req.body;
      if (weekly && !zone) return res.status(400).json({ error: 'Invalid time zone' });

      const link = await resolveLink(req.params.token);
      if (!link) return res.status(404).json({ error: 'This invite link is no longer active' });
      if (flockIsOver(link)) return res.status(409).json(PLAN_OVER);

      const hostId = await hostRowId(link, guestToken);
      if (hostId === null) return res.status(403).json(NOT_HOST);
      if (!hostMayChange(res, hostId)) return;

      const saved = await pool.query(
        `UPDATE flocks SET web_weekly_zone = $2, updated_at = NOW()
          WHERE id = $1 AND creator_id IS NULL AND event_time IS NOT NULL
            AND status NOT IN ('completed', 'cancelled')
          RETURNING web_weekly_zone, (event_time AT TIME ZONE 'UTC') AS event_at`,
        [link.flock_id, weekly ? zone : null]
      );
      if (saved.rows.length === 0) return res.status(409).json(PLAN_OVER);
      // It counts as the host being about, which is what keeps a repeat going.
      if (weekly) {
        await pool.query(
          'UPDATE guest_rsvps SET updated_at = NOW() WHERE id = $1 AND COALESCE(is_hidden, false) = false',
          [hostId]
        );
      }
      res.json({ weekly: weeklyClock(saved.rows[0].event_at, saved.rows[0].web_weekly_zone) });
    } catch (err) {
      console.error('Weekly plan error:', err);
      if (!res.headersSent) res.status(500).json({ error: 'Could not save that' });
    }
  }
);

// GET /api/guest/:token/calendar: the plan for the phone's own calendar. A page the browser goes to
// and not a fetch, so what it cannot give is said in a sentence.
router.get('/:token/calendar',
  param('token').trim().isLength({ min: LINK_TOKEN_PARAM_MIN, max: LINK_TOKEN_PARAM_MAX }),
  async (req, res) => {
    try {
      if (!validationResult(req).isEmpty()) return res.status(400).type('text').send('That link is not complete.');
      const link = await resolveLink(req.params.token);
      if (!link) return res.status(404).type('text').send('This invite link is no longer active');
      if (!link.event_at) return res.status(409).type('text').send('This plan has no set time.');
      if (flockIsOver(link)) return res.status(409).type('text').send('This plan is over.');
      const entry = planCalendar({
        name: link.name,
        place: link.venue_name,
        at: link.event_at,
        weeklyZone: link.web_weekly_zone,
        url: `${inviteBase()}/${link.unclaimed === true ? 'w' : 'i'}/${req.params.token}`,
      });
      res.set('Cache-Control', 'private, no-store');
      // Android has nothing that opens a calendar file from the browser, and Google Calendar takes
      // the same event off an address.
      if (/android/i.test(String(req.headers['user-agent'] || ''))) return res.redirect(302, entry.google);
      res.set('Content-Type', 'text/calendar; charset=utf-8');
      res.set('Content-Disposition', 'inline; filename="plan.ics"');
      return res.send(entry.ics);
    } catch (err) {
      console.error('Guest calendar error:', err);
      if (!res.headersSent) res.status(500).type('text').send('That did not load. Try again.');
    }
  }
);

// The night-of tap, from the link. services/reconfirmSweep.js opens the window a few hours before a
// confirmed plan and it closes at the plan's time (utils/reconfirm.js). A guest who is out gets a
// 409; one who already tapped gets the current count. Announced to members as a guest RSVP is, so
// the chat's count moves.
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
      if (!guest.rows.length) {
        return res.status(403).json((await retiredOnJoin(link.flock_id, req.body.guestToken)) || { error: 'RSVP first' });
      }
      const g = guest.rows[0];
      if (g.status !== 'in') {
        return res.status(409).json({
          code: 'NOT_IN',
          error: "You're down as out. Tap I'm in first if that changed.",
        });
      }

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

      // Window-bound, like the member tap (utils/reconfirm.js): the write re-checks the
      // window and changes only a row that has not answered it.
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

// Anyone holding the link can join, as with RSVPs and votes: the token is the credential, and a
// host who leaked it revokes and shares again (routes/flocks.js). Joining needs an account, so
// bans, blocks (the roster gate below), reports and the age floor all apply.

// A leaked link must not be able to pack a flock.
const LINK_JOIN_MEMBER_CAP = 50;

// A plan started on the website has no members until its host keeps it, so nobody else can
// join it yet.
const UNCLAIMED_REFUSAL = {
  code: 'unclaimed',
  error: 'Whoever started this plan has not moved it into the app yet. Answer here with your name for now.',
};

// And one account cannot spend the route in a loop.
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
      // The same sentence the other three routes answer a dead token with.
      if (!link) return res.status(404).json({ error: 'This invite link is no longer active' });
      if (flockIsOver(link)) {
        return res.status(409).json({ error: 'This plan is over. Ask them to start a new one.' });
      }

      if (!joinCounter.allow(`${req.user.id}|${link.flock_id}`)) {
        // JOIN_WINDOW_MS is an hour, so the sentence may not say a minute.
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

      const rawGuestToken = req.body && req.body.guestToken;
      const guestUuid = (typeof rawGuestToken === 'string'
        && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawGuestToken))
        ? rawGuestToken : null;

      // The block rule for a NEW membership is asked inside the join's transaction below,
      // under the plan's row lock.
      if (existing.rows.length && existing.rows[0].status === 'accepted') {
        // A member without the app opens the link on a laptop, answers by name, then taps
        // "Sign in and join".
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
            // The same two statements, and the same reading of them, as the new-member
            // path below, so a fixture that answers one path answers both.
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

      const client = await pool.connect();
      let joined = false;
      let overCap = false;
      let planOver = false;
      let refused = false;
      let unclaimed = false;
      let claiming = false;
      try {
        await client.query('BEGIN');
        // A join that may carry a guest vote takes the vote routes' flockvote:
        // lock before anything else, the order every vote writer takes it in.
        if (guestUuid) {
          await lockVoteSlot((q, p) => client.query(q, p), link.flock_id, req.user.id);
        }
        // The flock row lock next, the same one POST /api/billing/:flockId/ create holds
        // while it reads the accepted roster and commits a bill divided across it.
        await client.query('SELECT id FROM flocks WHERE id = $1 FOR UPDATE', [link.flock_id]);
        // A cancel is an UPDATE on the row just locked, so what this reads is what the
        // join commits against, the rule POST /api/flocks/:id/join follows.
        const locked = await client.query('SELECT status FROM flocks WHERE id = $1', [link.flock_id]);
        if (TERMINAL_FLOCK_STATUSES.has(String((locked.rows[0] && locked.rows[0].status) || ''))) {
          planOver = true;
          await client.query('ROLLBACK');
        }

        // Keeping a web plan: the caller holds its host row's token. Read under the row lock,
        // so of two arriving together the second finds a creator and joins like anybody else.
        if (!planOver && link.unclaimed) {
          const owner = await client.query('SELECT creator_id FROM flocks WHERE id = $1', [link.flock_id]);
          if (owner.rows[0] && owner.rows[0].creator_id == null) {
            const host = guestUuid
              ? await client.query(
                `SELECT 1 FROM guest_rsvps
                  WHERE flock_id = $1 AND guest_token = $2 AND is_host AND COALESCE(is_hidden, false) = false`,
                [link.flock_id, guestUuid]
              )
              : { rows: [] };
            if (host.rows.length > 0) {
              claiming = true;
            } else {
              unclaimed = true;
              await client.query('ROLLBACK');
            }
          }
        }

        // Joining would hand over the venue, the time and the chat of a plan that has somebody in
        // it one of the two has blocked, while every read hides them from each other. A block that
        // let the person walk into the evening unseen would be worse than none, so the join is
        // refused.
        if (!planOver && !unclaimed) {
          const blocked = await client.query(ROSTER_BLOCK_SQL, [link.flock_id, req.user.id]);
          if (blocked.rows.length > 0) {
            refused = true;
            await client.query('ROLLBACK');
          }
        }

        if (!planOver && !unclaimed && !refused) {
          await client.query("SELECT pg_advisory_xact_lock(hashtext('flock_join:' || $1::text))", [String(link.flock_id)]);
        }

        // An already-invited account is not new weight on the flock: the host
        // put them there. Only a link walk-up is capped.
        if (!planOver && !unclaimed && !refused && !wasInvited) {
          const count = await client.query(
            "SELECT COUNT(*)::int AS n FROM flock_members WHERE flock_id = $1 AND status = 'accepted'",
            [link.flock_id]
          );
          if (count.rows[0].n >= LINK_JOIN_MEMBER_CAP) {
            overCap = true;
            await client.query('ROLLBACK');
          }
        }

        if (claiming && !planOver && !refused && !overCap) {
          // The same gate the member insert below carries, on the write that hands the plan over.
          // In the app a plan is on once.
          const kept = await client.query(
            `UPDATE flocks SET creator_id = $2, web_ip_hash = $3, web_weekly_zone = NULL, updated_at = NOW()
              WHERE id = $1 AND creator_id IS NULL
                AND EXISTS (SELECT 1 FROM users u WHERE u.id = $2 AND u.email_verified IS NOT FALSE)`,
            [link.flock_id, req.user.id, KEPT_WEB_PLAN]
          );
          if (kept.rowCount === 0) {
            unclaimed = true;
            claiming = false;
            await client.query('ROLLBACK');
          }
        }

        if (!planOver && !unclaimed && !refused && !overCap) {
          // The last line of the unverified-account gate, at the write itself. requireVerified and
          // the middleware's deny list already refuse this request; this holds even if one of them
          // is not mounted. IS NOT FALSE, so a NULL reads as not gated (routes/flocks.js).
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
          // HIDE, not delete: hidden rows keep their cap slot by the ledger's own rule,
          // and every read already filters is_hidden.
          if (guestUuid) {
            const hid = claiming
              ? await client.query(RETIRE_HOST_ON_CLAIM_SQL, [link.flock_id, guestUuid, req.user.id])
              : await client.query(RETIRE_ON_LINK_JOIN_SQL, [link.flock_id, guestUuid, req.user.id]);
            // Remembered for the fan-out after the response (see below).
            res.locals.hiddenGuestId = hid.rows.length ? hid.rows[0].id : null;
            // carryGuestVote keeps the newer pick, under the flockvote: lock, in this
            // transaction.
            if (res.locals.hiddenGuestId) {
              res.locals.carriedVote = await carryGuestVote(
                (q, p) => client.query(q, p), link.flock_id, req.user.id, [res.locals.hiddenGuestId]
              );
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

      if (unclaimed) return res.status(409).json(UNCLAIMED_REFUSAL);

      if (refused) {
        // The in-app accept's refusal, word for word (utils/blocks.js).
        return res.status(403).json(ROSTER_BLOCK_REFUSAL);
      }

      if (overCap) {
        return res.status(409).json({
          error: 'This plan is full. Ask them to add you in the app.',
          flockFull: true,
        });
      }

      res.json({ flockId: link.flock_id, flockName: link.name, joined, ...(claiming ? { claimed: true } : {}) });

      // Everything below is after the response: the membership is committed and
      // the joiner is not waiting on the rest of the flock finding out.
      if (!joined) return;
      try {
        const io = req.app.get('io');
        if (io) {
          // The event a moderator takedown sends drops the entry and its count on every
          // client (App.js applyTakedownToFlocks).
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
          // Through the RSVP digest: a whole group joins on one link at once, and these pushes
          // replace each other on the lock screen.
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
  placeProblem,
  newLinkToken,
  LINK_TOKEN_ALPHABET,
  LINK_TOKEN_LENGTH,
  LINK_TOKEN_PARAM_MAX,
  allowNewGuest,
  normalizeGuestName,
  newGuestLog,
  // Exposed for __tests__/guestSurfaceAbuse.test.js, which pins the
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
  webAddressBucket,
  OPEN_WEB_PLAN,
  KEPT_WEB_PLAN,
  WEB_PLAN_PLACE_MAX,
  WEB_PLANS_PER_ADDRESS_PER_HOUR,
  WEB_PLANS_PER_ADDRESS_PER_DAY,
  WEB_PLANS_PER_DAY,
};
