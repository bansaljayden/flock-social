const express = require('express');
const { body, param } = require('express-validator');
const pool = require('../config/database');
const { authenticate } = require('../middleware/auth');
const { rejectIfProfaneVenue } = require('../utils/moderation');
const { getInvisibleUserIds } = require('../utils/blocks');
const { pushIfOffline, isPushConfigured } = require('../services/pushHelper');
// Shape before content — see validators/shape.js.
const { INT4_MAX, scalarOnly, freeText, rejectInvalid } = require('../validators/shape');
// The venue page's own rules.
const { activeDealsForViewers, leadDeals } = require('../utils/venueDeals');
const { guestVotesFull } = require('../utils/guestRsvp');
const { listVenueOptions, recordVenueOption, withdrawVenueOption } = require('../utils/venueOptions');

const router = express.Router();

router.use(authenticate);

const flockIdParam = () => param('id').isInt({ min: 1, max: INT4_MAX }).withMessage('Invalid flock ID');

// Counts stay honest; a blocked person's name is never listed, either way round.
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

async function verifyFlockMember(flockId, userId) {
  const result = await pool.query(
    "SELECT id FROM flock_members WHERE flock_id = $1 AND user_id = $2 AND status = 'accepted'",
    [flockId, userId]
  );
  return result.rows.length > 0;
}

// A place locked in closes the vote too, or a later vote could put another ahead of it. Every vote
// write checks this in its own statement.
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

// Before any vote row, the order a plan's delete takes, or the two deadlock. KEY SHARE, so votes
// never wait on each other.
const VOTE_PLAN_LOCK_SQL = `SELECT id FROM flocks WHERE id = $1 FOR KEY SHARE`;
// SHARE: a lock-in waits for a vote already being written. Shares never wait on each other.
const VOTE_WRITE_LOCK_SQL = `SELECT id FROM flocks WHERE id = $1 FOR SHARE`;

// The one tally. Member votes keep names so each person's blocks can be applied; guests are counts
// only. A place with no votes comes last.
async function collectVoteRows(flockId) {
  // By name alone, as the unique key is: with the id one venue splits into several and its guest
  // votes count twice.
  const memberTally = pool.query(
    `SELECT venue_name,
            MIN(venue_id) FILTER (WHERE venue_id IS NOT NULL) AS venue_id,
            (SELECT f.venue_id FROM flocks f WHERE f.id = $1 AND f.venue_name = vv.venue_name) AS plan_place_id,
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

  // A guest taken down must stop counting here too.
  const guestTally = pool.query(
    `SELECT gv.venue_name, COUNT(*)::int AS guest_count,
            (SELECT f.venue_id FROM flocks f WHERE f.id = $1 AND f.venue_name = gv.venue_name) AS plan_place_id
     FROM guest_votes gv
     JOIN guest_rsvps gr ON gr.id = gv.guest_rsvp_id
     WHERE gv.flock_id = $1 AND COALESCE(gr.is_hidden, false) = false AND gr.status = 'in'
     GROUP BY gv.venue_name`,
    [flockId]
  ).catch((err) => {
    // A database without these tables or columns has no guest votes. Any other failure is the
    // caller's: this decides where people go, so it must not be a silent zero.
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

  // Guests are capped per flock and not per person, so together they count for at most the members'
  // votes. GUEST_VOTES_FULL lifts it.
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
  // The plan's own place gets the plan's id, unless another row has it.
  const own = [...raw.rows, ...guests.rows].find(r => r.plan_place_id);
  if (own && !rows.some(r => r.venue_id === own.plan_place_id)) {
    const row = rows.find(r => r.venue_name === own.venue_name);
    row.venue_id = row.venue_id || own.plan_place_id;
  }
  return rows;
}

// Answers a member's id with a Map of place id to deal.
async function voteDealsFor(rows, viewerIds) {
  let seenBy;
  try {
    seenBy = await activeDealsForViewers((rows || []).map((r) => r.venue_id), viewerIds);
  } catch (err) {
    console.error('[venues] vote deals read failed, the options go without:', err.message);
    const none = new Map();
    return () => none;
  }
  // Two answers at most: known to be 21, or not.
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
        // guest_count below is the raw number.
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

// Once, when every member but the host has voted. Claimed in the statement that checks
// (votes_in_pushed_at, migration 099), so two votes at once send one push and a deploy forgets
// nothing.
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

// Each sees only the names and deals they may.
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

router.post('/:id/vote',
  [
    flockIdParam(),
    // Stored in a VARCHAR(255) and sent to the whole flock.
    freeText(body('venue_name'), 'venue name')
      .isLength({ min: 1 }).withMessage('Venue name is required')
      .isLength({ max: 255 }).withMessage('Venue name too long'),
    scalarOnly(body('venue_id').optional(), 'venue id').trim().isLength({ max: 255 }).withMessage('Venue id too long'),
  ],
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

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

      // Google's text gets Google's screen (moderateVenueText).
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
        // flockvote:, the plan, then the rows it writes: the order every join takes.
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
        // The write reads the status itself; an empty write is read back below.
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
          // The plan closed or is gone, so the DELETE above goes back too and the caller keeps
          // their vote. Read on this client, so refused votes do not each wait for another
          // connection.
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

      // The client re-sends its pick whenever the list changes.
      let talliedRows = null;
      const tally = await tallyAfterCommit(req, flockId, venue_name, true, (rows) => { talliedRows = rows; });
      res.status(changed ? 201 : 200).json({ vote, ...tally });

      // A re-sent pick cannot be the vote that finished it.
      if (changed && talliedRows) await notifyHostVotesIn(req.app.get('io'), flockId, req.user.id, talliedRows);
    } catch (err) {
      console.error('Vote error:', err);
      res.status(500).json({ error: 'Failed to vote' });
    }
  }
);

router.delete('/:id/vote', flockIdParam(), async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;

    const flockId = req.params.id;

    if (!(await verifyFlockMember(flockId, req.user.id))) {
      return res.status(403).json({ error: 'Not a member of this flock' });
    }

    // Taking a vote back closes when voting does.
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
      // Nothing was written.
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

router.get('/:id/votes', flockIdParam(), async (req, res) => {
  try {
    if (rejectInvalid(req, res)) return;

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

// So there is one tally and one block rule.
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
module.exports.broadcastGuestVote = broadcastGuestVote;
// For sockets/handlers.js, which also sends `new_vote`.
module.exports.collectVoteRows = collectVoteRows;
module.exports.tailorVotes = tailorVotes;
// For the socket vote.
module.exports.voteDealsFor = voteDealsFor;
module.exports.verifyFlockMember = verifyFlockMember;
module.exports.votingClosedReason = votingClosedReason;
module.exports.votingClosedFor = votingClosedFor;
module.exports.VOTE_PLAN_LOCK_SQL = VOTE_PLAN_LOCK_SQL;
module.exports.VOTE_WRITE_LOCK_SQL = VOTE_WRITE_LOCK_SQL;
// For the socket vote, which can finish the same vote.
module.exports.notifyHostVotesIn = notifyHostVotesIn;
module.exports.VOTES_IN_CLAIM_SQL = VOTES_IN_CLAIM_SQL;
module.exports.votesInPush = votesInPush;
