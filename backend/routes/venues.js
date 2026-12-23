const express = require('express');
const { body, param, validationResult } = require('express-validator');
const pool = require('../config/database');
const { authenticate } = require('../middleware/auth');
const { rejectIfProfaneVenue } = require('../utils/moderation');
const { getInvisibleUserIds } = require('../utils/blocks');
const { pushIfOffline, isPushConfigured } = require('../services/pushHelper');
// Shape before content — see validators/shape.js.
const { scalarOnly, freeText } = require('../validators/shape');
// Which of a venue's deals a person sees, the venue page's own rules
// (utils/venueDeals.js). See voteDealsFor below.
const { activeDealsForViewers, leadDeals } = require('../utils/venueDeals');
const { guestVotesFull } = require('../utils/guestRsvp');
const { listVenueOptions, recordVenueOption, withdrawVenueOption } = require('../utils/venueOptions');

const router = express.Router();

router.use(authenticate);

// flocks.id is INTEGER. A bare isInt() accepts 99999999999, which Postgres
// rejects with 22003 — a 500 on a route where the honest answer is "no such
// flock". Same bound routes/flocks.js already uses on its own :id params.
const INT4_MAX = 2147483647;
const flockIdParam = () => param('id').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID');

// Voter identities respect mutual blocks: counts stay honest, but a
// blocked user's id/name never appears in a voters list either direction.
async function invisibleSetsForFlock(flockId) {
  const members = await pool.query(
    "SELECT user_id FROM flock_members WHERE flock_id = $1 AND status = 'accepted'",
    [flockId]
  );
  const ids = members.rows.map(r => r.user_id);
  if (ids.length === 0) return { ids, sets: new Map() };
  const blocks = await pool.query(
    'SELECT blocker_id, blocked_id FROM user_blocks WHERE blocker_id = ANY($1::int[]) OR blocked_id = ANY($1::int[])',
    [ids]
  );
  const sets = new Map(ids.map(id => [id, new Set()]));
  for (const b of blocks.rows) {
    if (sets.has(b.blocker_id)) sets.get(b.blocker_id).add(b.blocked_id);
    if (sets.has(b.blocked_id)) sets.get(b.blocked_id).add(b.blocker_id);
  }
  return { ids, sets };
}

// Helper: check flock membership
async function verifyFlockMember(flockId, userId) {
  const result = await pool.query(
    "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
    [flockId, userId]
  );
  return result.rows.length > 0;
}

// The tally has a closing time (game-rule abuse round)
// A place locked in closes it too, or a vote cast after the lock puts another place ahead of the
// one the plan is going to. Every vote write checks the same list in its own statement.
const VOTING_CLOSED = new Set(['completed', 'cancelled', 'confirmed', 'locked']);

// Null when a plan with this status takes votes, or the message saying why it does not.
function votingClosedFor(status) {
  if (!VOTING_CLOSED.has(status)) return null;
  if (status === 'cancelled') return 'This plan was cancelled, so its venue vote is closed';
  if (status === 'completed') return 'This plan is finished, so its venue vote is closed';
  return 'The place is locked in, so the venue vote is closed';
}

// Returns null when the flock is open to votes, or the message explaining why it is not.
async function votingClosedReason(flockId, db = pool) {
  const flock = await db.query('SELECT status FROM flocks WHERE id = $1', [flockId]);
  if (flock.rows.length === 0) return 'Flock not found';
  return votingClosedFor(flock.rows[0].status);
}

// Taken before any vote row. Switching a vote deletes one row and inserts another, and deleting
// a plan takes those rows in the other order, so without this the two can deadlock. KEY SHARE,
// so votes by different members never wait on each other. Shared with sockets/handlers.js and
// routes/guest.js.
const VOTE_PLAN_LOCK_SQL = `SELECT id FROM flocks WHERE id = $1 FOR KEY SHARE`;
// Vote writes take the plan's row in SHARE mode: a lock-in's UPDATE of the status waits for a share
// but not for a key share, so a vote already being written lands before the lock. Shares never wait on each other.
const VOTE_WRITE_LOCK_SQL = `SELECT id FROM flocks WHERE id = $1 FOR SHARE`;

// Every tally in this file comes from here so the REST responses, the socket
// broadcasts and the GET all agree: member votes carry identities (kept
// internally so each recipient's blocked users can be stripped), guest-link
// votes are counts only. A place put up with no vote on it now comes last, with zeros.
async function collectVoteRows(flockId) {
  // Grouped by name alone, as the unique key is. Grouping by place id too splits one venue into
  // several rows and counts its guest votes twice.
  const memberTally = pool.query(
    `SELECT venue_name,
            MIN(venue_id) FILTER (WHERE venue_id IS NOT NULL) AS venue_id,
            COUNT(*)::int AS member_count,
            ARRAY_AGG(json_build_object('id', u.id, 'name', u.name)) AS voter_rows
     FROM venue_votes vv
     JOIN users u ON u.id = vv.user_id AND u.is_banned IS NOT TRUE
     JOIN flock_members fm ON fm.flock_id = vv.flock_id AND fm.user_id = vv.user_id
       AND fm.status = 'accepted'
     WHERE vv.flock_id = $1
     GROUP BY venue_name
     ORDER BY member_count DESC`,
    [flockId]
  );

  // This counted guest votes WITHOUT the is_hidden join that
  // routes/guest.js applies, so a guest whose RSVP a moderator took down still
  // moved the member-facing tally. A takedown has to remove them everywhere.
  const guestTally = pool.query(
    `SELECT gv.venue_name, COUNT(*)::int AS guest_count
     FROM guest_votes gv
     JOIN guest_rsvps gr ON gr.id = gv.guest_rsvp_id
     WHERE gv.flock_id = $1 AND COALESCE(gr.is_hidden, false) = false AND gr.status = 'in'
     GROUP BY gv.venue_name`,
    [flockId]
  ).catch((err) => {
    // A database without these two tables or the is_hidden column (migrations 001 and 005) has no
    // guest votes to miss, so 42P01 and 42703 read as none. Any other failure reaches the caller:
    // this tally decides where people go, and a silent zero would change that. Once a vote has been
    // saved, broadcastGuestVote and tallyAfterCommit catch a failed tally themselves, so a saved
    // vote is never answered as an error.
    if (err?.code === '42P01' || err?.code === '42703') {
      console.warn('[venues] guest vote tally skipped: schema not migrated (' + err.code + ')');
      return { rows: [] };
    }
    throw err;
  });

  // All at once: this runs on every vote, un-vote, guest vote and open of the list.
  const [raw, guests, options] = await Promise.all([
    memberTally, guestTally, listVenueOptions((q, p) => pool.query(q, p), flockId),
  ]);
  const guestByVenue = Object.fromEntries(guests.rows.map(g => [g.venue_name, g.guest_count]));

  // Guest votes for a venue count for at most the number of votes members cast on the whole flock.
  // Guest RSVPs are capped per flock and not per person, so one holder of the link could otherwise
  // outvote everyone with no name attached. GUEST_VOTES_FULL (utils/guestRsvp.js) lifts the cap.
  const memberVotesCast = raw.rows.reduce((n, v) => n + v.member_count, 0);
  const guestCap = guestVotesFull() ? Infinity : Math.max(memberVotesCast, 1);
  const weigh = (n) => Math.min(n, guestCap);

  const rows = raw.rows.map(v => ({
    venue_name: v.venue_name,
    venue_id: v.venue_id,
    member_count: v.member_count,
    guest_count: guestByVenue[v.venue_name] || 0,
    guest_weight: weigh(guestByVenue[v.venue_name] || 0),
    voter_rows: v.voter_rows || [],
  }));
  // Venues only guests have voted on so far still show up for members.
  for (const [name, n] of Object.entries(guestByVenue)) {
    if (!rows.some(r => r.venue_name === name)) {
      rows.push({ venue_name: name, venue_id: null, member_count: 0, guest_count: n, guest_weight: weigh(n), voter_rows: [] });
    }
  }
  for (const o of options) {
    const row = rows.find(r => r.venue_name === o.venue_name);
    if (!row) {
      rows.push({ venue_name: o.venue_name, venue_id: o.venue_id, member_count: 0, guest_count: 0, guest_weight: 0, voter_rows: [] });
    } else if (!row.venue_id) {
      // A row only guests vote on carries no place id of its own.
      row.venue_id = o.venue_id;
    }
  }
  return rows;
}

// Answers a function from a member's id to a Map of place id to that member's
// deal, for tailorVotes.
async function voteDealsFor(rows, viewerIds) {
  let seenBy;
  try {
    seenBy = await activeDealsForViewers((rows || []).map((r) => r.venue_id), viewerIds);
  } catch (err) {
    console.error('[venues] vote deals read failed, the options go without:', err.message);
    const none = new Map();
    return () => none;
  }
  // At most two answers exist (known to be 21, or not), so each is cut to its
  // lead deals once however many members there are.
  const lead = new Map();
  return (viewerId) => {
    const seen = seenBy(viewerId);
    if (!lead.has(seen)) lead.set(seen, leadDeals(seen));
    return lead.get(seen);
  };
}

// Wire shape for one recipient.
function tailorVotes(rows, invisible, { voterObjects = false, viewerId = null, deals = null } = {}) {
  // Ties break toward the venue MEMBERS picked.
  return [...rows]
    .sort((a, b) =>
      ((b.member_count + b.guest_weight) - (a.member_count + a.guest_weight))
      || (b.member_count - a.member_count))
    .map(v => {
      const visible = v.voter_rows.filter(p => !invisible.has(p.id));
      const row = {
        venue_name: v.venue_name,
        venue_id: v.venue_id,
        // Members count themselves; guests count up to the roster's own size
        // (see collectVoteRows). guest_count below is still the raw number.
        vote_count: v.member_count + v.guest_weight,
        guest_count: v.guest_count,
        voters: voterObjects ? visible : visible.map(p => p.name),
      };
      if (!voterObjects && viewerId != null) {
        row.mine = v.voter_rows.some(p => Number(p.id) === Number(viewerId));
      }
      const deal = deals && v.venue_id ? deals.get(v.venue_id) : null;
      if (deal) row.deal = deal;
      return row;
    });
}

// Tell the host when the vote is done: once, the first time every accepted member other than the
// host has a vote in. "The votes are in" stays true when the host has not voted.
// Claimed in the statement that checks (flocks.votes_in_pushed_at, migration 099), so two votes
// landing together send one push and a changed pick sends none. A column, because push_debounce is
// cleared after an hour and a Map is empty after every deploy. When the host's own vote is the one
// that completes it, the claim is taken and nothing is sent.
const VOTES_IN_CLAIM_SQL = `
  UPDATE flocks f
     SET votes_in_pushed_at = NOW()
   WHERE f.id = $1
     AND f.status = 'planning'
     AND f.votes_in_pushed_at IS NULL
     AND EXISTS (
       SELECT 1 FROM flock_members m
         JOIN users u ON u.id = m.user_id AND u.is_banned IS NOT TRUE
        WHERE m.flock_id = f.id AND m.status = 'accepted' AND m.user_id <> f.creator_id
     )
     AND NOT EXISTS (
       SELECT 1 FROM flock_members m
         JOIN users u ON u.id = m.user_id AND u.is_banned IS NOT TRUE
        WHERE m.flock_id = f.id AND m.status = 'accepted' AND m.user_id <> f.creator_id
          AND NOT EXISTS (
            SELECT 1 FROM venue_votes v WHERE v.flock_id = f.id AND v.user_id = m.user_id
          )
     )
  RETURNING f.creator_id, f.name`;

// The words, from the tally every screen draws.
function votesInPush(rows, planName) {
  const plan = planName || 'your plan';
  const ranked = tailorVotes(rows, new Set()).filter((v) => v.vote_count > 0);
  if (ranked.length === 0) return null;
  const top = ranked[0].vote_count;
  const tied = ranked.filter((v) => v.vote_count === top);
  if (tied.length === 1) {
    return { title: 'The votes are in', body: `${ranked[0].venue_name} is ahead for ${plan}. Lock it in?` };
  }
  if (tied.length === 2) {
    return { title: 'The votes are in', body: `${tied[0].venue_name} and ${tied[1].venue_name} are tied for ${plan}. Your call.` };
  }
  return { title: 'The votes are in', body: `${tied.length} places are tied for ${plan}. Your call.` };
}

async function notifyHostVotesIn(io, flockId, voterId, rows) {
  if (!isPushConfigured()) return false;
  try {
    const claim = await pool.query(VOTES_IN_CLAIM_SQL, [flockId]);
    if (claim.rowCount === 0) return false;
    const { creator_id: hostId, name } = claim.rows[0];
    if (Number(hostId) === Number(voterId)) return false;
    const words = votesInPush(rows, name);
    if (!words) return false;
    await pushIfOffline(io, hostId, words.title, words.body,
      { type: 'flock_votes_in', flockId: String(flockId) });
    return true;
  } catch (err) {
    console.error('Votes-in push error:', err.message);
    return false;
  }
}

// Broadcast the new tallies to every other accepted member, tailored to what each of them
// is allowed to see: whose names, and which deals.
async function broadcastVotes(req, flockId, rows, venue_name, notify = true) {
  const io = req.app.get('io');
  const { ids, sets } = await invisibleSetsForFlock(flockId);
  const dealsOf = await voteDealsFor(rows, [...ids, req.user.id]);
  if (io && notify) {
    for (const uid of ids) {
      if (uid === req.user.id) continue;
      const invisible = sets.get(uid) || new Set();
      if (invisible.has(req.user.id)) continue; // blocked pair: no event at all
      io.to(`user:${uid}`).emit('new_vote', {
        flockId: parseInt(flockId, 10),
        voter: { userId: req.user.id, name: req.user.name },
        venue_name,
        votes: tailorVotes(rows, invisible, { viewerId: uid, deals: dealsOf(uid) }),
      });
    }
  }
  return { invisible: sets.get(req.user.id) || new Set(), deals: dealsOf(req.user.id) };
}

// Read it, tell the room, and hand the caller their own view.
async function tallyAfterCommit(req, flockId, venueName, notify, onRows) {
  try {
    const rows = await collectVoteRows(flockId);
    if (typeof onRows === 'function') onRows(rows);
    const { invisible: myInvisible, deals: myDeals } = await broadcastVotes(req, flockId, rows, venueName, notify);
    return { votes: tailorVotes(rows, myInvisible, { viewerId: req.user.id, deals: myDeals }) };
  } catch (err) {
    console.error('[venues] vote saved, tally after it failed:', err.message);
    return { votes: null, tallyUnavailable: true };
  }
}

// POST /api/flocks/:id/vote - Vote for a venue
router.post('/:id/vote',
  [
    flockIdParam(),
    // This was the ONE venue-name write with no stripHtml, no
    // profanity screen and no maximum length — the socket `vote_venue` handler
    // does all three (sockets/handlers.js). The name is persisted and
    // broadcast to the whole flock, and 255 matches the VARCHAR(255) column,
    // so an over-long name was a 500 from Postgres instead of a 400.
    freeText(body('venue_name'), 'venue name')
      .isLength({ min: 1 }).withMessage('Venue name is required')
      .isLength({ max: 255 }).withMessage('Venue name too long'),
    scalarOnly(body('venue_id').optional(), 'venue id').trim().isLength({ max: 255 }).withMessage('Venue id too long'),
  ],
  async (req, res) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: errors.array()[0].msg });
      }

      const flockId = req.params.id;

      if (!(await verifyFlockMember(flockId, req.user.id))) {
        return res.status(403).json({ error: 'Not a member of this flock' });
      }

      // The plan has to still be a plan (see votingClosedReason).
      const closed = await votingClosedReason(flockId);
      if (closed) {
        return res.status(closed === 'Flock not found' ? 404 : 409).json({ error: closed });
      }

      const { venue_name, venue_id } = req.body;

      // Same UGC screen the socket path runs (Apple 1.2). Google's text is
      // screened as Google's text; see moderateVenueText.
      if (rejectIfProfaneVenue(res, venue_name, venue_id)) return;

      // One vote per member per flock.
      const client = await pool.connect();
      let vote;
      let changed;
      try {
        await client.query('BEGIN');
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtext('flockvote:' || $1::text || ':' || $2::text))",
          [String(flockId), String(req.user.id)]
        );
        // Then the plan's row, before any vote row (VOTE_PLAN_LOCK_SQL and VOTE_WRITE_LOCK_SQL
        // have why): flockvote:, the plan, then the rows it writes, the order every join takes
        // them in.
        await client.query(VOTE_WRITE_LOCK_SQL, [flockId]);
        const before = await client.query(
          'SELECT venue_name FROM venue_votes WHERE flock_id = $1 AND user_id = $2',
          [flockId, req.user.id]
        );
        changed = !(before.rows.length === 1 && before.rows[0].venue_name === venue_name);
        await client.query(
          'DELETE FROM venue_votes WHERE flock_id = $1 AND user_id = $2 AND venue_name <> $3',
          [flockId, req.user.id, venue_name]
        );
        // The write reads the status in the same statement, so it decides for itself; an
        // empty write is read back below.
        const upsert = await client.query(
          `INSERT INTO venue_votes (flock_id, user_id, venue_name, venue_id)
           SELECT $1::int, $2::int, $3::text, $4::text
            WHERE EXISTS (SELECT 1 FROM flocks WHERE id = $1::int AND status NOT IN ('completed', 'cancelled', 'confirmed', 'locked'))
           ON CONFLICT (flock_id, user_id, venue_name)
           DO UPDATE SET venue_id = COALESCE(EXCLUDED.venue_id, venue_votes.venue_id)
           RETURNING *`,
          [flockId, req.user.id, venue_name, venue_id || null]
        );
        if (upsert.rowCount === 0) {
          // Nothing written means the plan closed or vanished under the
          // vote, or its status could not be read as open. Whatever the
          // reason, a transaction whose write did not land is not
          // committed: the DELETE above goes back with it, so the vote the
          // caller had stays. The reason is read on this client rather than
          // the pool, so a burst of refused votes cannot hold every
          // connection while each waits for one more.
          await client.query('ROLLBACK');
          const closedNow = await votingClosedReason(flockId, client);
          if (closedNow) {
            return res.status(closedNow === 'Flock not found' ? 404 : 409).json({ error: closedNow });
          }
          return res.status(409).json({ error: 'The plan changed while your vote was being saved. Try again.' });
        }
        await recordVenueOption((q, p) => client.query(q, p), flockId, req.user.id, venue_name, venue_id);
        await client.query('COMMIT');
        vote = upsert.rows[0];
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }

      // Re-voting for the venue you already picked is a no-op, not an error:
      // the client re-sends its current pick whenever the vote list changes.
      let talliedRows = null;
      const tally = await tallyAfterCommit(req, flockId, venue_name, true, (rows) => { talliedRows = rows; });
      res.status(changed ? 201 : 200).json({ vote, ...tally });

      // A re-sent pick changed nothing and cannot be the vote that finished it,
      // and a tally that could not be read gives nothing to judge it by.
      if (changed && talliedRows) await notifyHostVotesIn(req.app.get('io'), flockId, req.user.id, talliedRows);
    } catch (err) {
      console.error('Vote error:', err);
      res.status(500).json({ error: 'Failed to vote' });
    }
  }
);

router.delete('/:id/vote', flockIdParam(), async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }

    const flockId = req.params.id;

    if (!(await verifyFlockMember(flockId, req.user.id))) {
      return res.status(403).json({ error: 'Not a member of this flock' });
    }

    // Taking a vote back is the half of this that rewrites history rather than
    // just adding to it, so it gets the same closing time (votingClosedReason).
    const closed = await votingClosedReason(flockId);
    if (closed) {
      return res.status(closed === 'Flock not found' ? 404 : 409).json({ error: closed });
    }

    // And it is read before the COMMIT, while the lock is still held.
    const client = await pool.connect();
    let removed;
    let refusal = null;
    try {
      await client.query('BEGIN');
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('flockvote:' || $1::text || ':' || $2::text))",
        [String(flockId), String(req.user.id)]
      );
      await client.query(VOTE_WRITE_LOCK_SQL, [flockId]);
      removed = await client.query(
        `DELETE FROM venue_votes
          WHERE flock_id = $1::int AND user_id = $2::int
            AND EXISTS (SELECT 1 FROM flocks WHERE id = $1::int AND status NOT IN ('completed', 'cancelled', 'confirmed', 'locked'))
          RETURNING venue_name`,
        [flockId, req.user.id]
      );
      if (removed.rows.length === 0) {
        const closedNow = await votingClosedReason(flockId, client);
        if (closedNow) {
          refusal = { status: closedNow === 'Flock not found' ? 404 : 409, error: closedNow };
        } else {
          const held = await client.query(
            'SELECT 1 FROM venue_votes WHERE flock_id = $1 AND user_id = $2 LIMIT 1',
            [flockId, req.user.id]
          );
          if (held.rows.length > 0) {
            refusal = { status: 409, error: 'The plan changed while your vote was being taken back. Try again.' };
          }
        }
      }
      for (const r of removed.rows) {
        await withdrawVenueOption((q, p) => client.query(q, p), flockId, req.user.id, r.venue_name);
      }
      // An empty delete wrote nothing, so a refusal and a quiet 200 end the
      // transaction the same way.
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    if (refusal) {
      return res.status(refusal.status).json({ error: refusal.error });
    }

    // Nothing removed means nothing changed, so peers get no event.
    const tally = await tallyAfterCommit(req, flockId, removed.rows[0]?.venue_name || null, removed.rows.length > 0);
    res.json({ removed: removed.rows.length, ...tally });
  } catch (err) {
    console.error('Unvote error:', err);
    res.status(500).json({ error: 'Failed to remove vote' });
  }
});

// GET /api/flocks/:id/votes - Get vote counts for a flock
router.get('/:id/votes', flockIdParam(), async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }

    const flockId = req.params.id;

    if (!(await verifyFlockMember(flockId, req.user.id))) {
      return res.status(403).json({ error: 'Not a member of this flock' });
    }

    const invisible = new Set(await getInvisibleUserIds(req.user.id));
    const rows = await collectVoteRows(flockId);
    // The reader's own view of each option's deal (voteDealsFor).
    const dealsOf = await voteDealsFor(rows, [req.user.id]);

    res.json({ votes: tailorVotes(rows, invisible, { voterObjects: true, deals: dealsOf(req.user.id) }) });
  } catch (err) {
    console.error('Get votes error:', err);
    res.status(500).json({ error: 'Failed to get votes' });
  }
});

// Sends a guest's vote to the plan. routes/guest.js calls this rather than emitting a payload of
// its own, so there is one tally and one block rule.
async function broadcastGuestVote(io, flockId, venue_name) {
  if (!io) return;
  try {
    const rows = await collectVoteRows(flockId);
    const { ids, sets } = await invisibleSetsForFlock(flockId);
    const dealsOf = await voteDealsFor(rows, ids);
    for (const uid of ids) {
      io.to(`user:${uid}`).emit('new_vote', {
        flockId: parseInt(flockId, 10),
        voter: { guest: true },
        venue_name,
        votes: tailorVotes(rows, sets.get(uid) || new Set(), { viewerId: uid, deals: dealsOf(uid) }),
      });
    }
  } catch (err) {
    console.error('Guest vote fan-out failed:', err.message);
  }
}

module.exports = router;
// A property on the router changes nothing about the mount in server.js — an
// express Router is a function object. Same pattern as checkin.js/stories.js.
module.exports.broadcastGuestVote = broadcastGuestVote;
// The tally, for sockets/handlers.js, which also sends `new_vote`. One copy of the arithmetic
// keeps the cap on guest votes (guestCap above) in both.
module.exports.collectVoteRows = collectVoteRows;
module.exports.tailorVotes = tailorVotes;
// Each member's deal on each option, for the socket vote's fan-out, so the two
// producers of `new_vote` tell a member the same thing about a deal.
module.exports.voteDealsFor = voteDealsFor;
module.exports.votingClosedReason = votingClosedReason;
module.exports.votingClosedFor = votingClosedFor;
module.exports.VOTE_PLAN_LOCK_SQL = VOTE_PLAN_LOCK_SQL;
module.exports.VOTE_WRITE_LOCK_SQL = VOTE_WRITE_LOCK_SQL;
// The host's "votes are in" push, for the socket vote path, which writes the
// same venue_votes rows and so can finish the same vote.
module.exports.notifyHostVotesIn = notifyHostVotesIn;
module.exports.VOTES_IN_CLAIM_SQL = VOTES_IN_CLAIM_SQL;
module.exports.votesInPush = votesInPush;
