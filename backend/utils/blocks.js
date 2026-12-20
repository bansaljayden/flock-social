// User blocking — mutual / bidirectional (Apple 1.2, Google UGC policy).
const pool = require('../config/database');
const { prepared } = require('../db/prepared');

//   ABSENT   — null, undefined, '', 0, false. "There is nobody on the other
//              side of this." Legitimate and common: services/pushHelper.js
//              gates on `actorId &&`, several socket handlers pass a value that
//              may not have arrived. Still false, exactly as before.
const ABSENT = Symbol('absent');

function participantId(value, which) {
  if (value === null || value === undefined || value === false
    || value === '' || value === 0 || value === '0') return ABSENT;
  // Number() is happy to manufacture a plausible id out of things that are not one, and
  // the check below only asks whether the RESULT is a positive integer.
  if (typeof value === 'boolean' || typeof value === 'object') {
    throw new TypeError(`blocks: unusable participant id (argument ${which}) — refusing to report "not blocked"`);
  }
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    // The value itself is not put in the message: it is user-supplied and this
    // string reaches a log. The position is what a developer needs.
    throw new TypeError(`blocks: unusable participant id (argument ${which}) — refusing to report "not blocked"`);
  }
  return n;
}

/**
 * True if A blocked B or B blocked A (mutual invisibility).
 *
 * `db` is an optional pg client. A caller that is ALREADY inside a transaction
 * must pass the client it is holding: without it this checks a second
 * connection out of a 20-slot pool while the first is still held, which is the
 * shape that turns a slow query into a pool exhaustion under load. Defaults to
 * the pool, so every existing caller is unchanged.
 */
async function isBlockedBetween(a, b, db = pool) {
  const x = participantId(a, 'a');
  const y = participantId(b, 'b');
  if (x === ABSENT || y === ABSENT || x === y) return false;
  const r = await db.query(
    `SELECT 1 FROM user_blocks
     WHERE (blocker_id = $1 AND blocked_id = $2)
        OR (blocker_id = $2 AND blocked_id = $1)
     LIMIT 1`,
    [x, y]
  );
  return r.rows.length > 0;
}

/**
 * True if A and B are blocked either way, OR either account is banned: "may these two
 * still exchange a message", in one statement.
 */
async function isBlockedOrBannedBetween(a, b, db = pool) {
  const x = participantId(a, 'a');
  const y = participantId(b, 'b');
  if (x === ABSENT || y === ABSENT || x === y) return false;
  const r = await db.query(
    `SELECT 1 FROM user_blocks
     WHERE (blocker_id = $1 AND blocked_id = $2)
        OR (blocker_id = $2 AND blocked_id = $1)
     UNION ALL
     SELECT 1 FROM users WHERE id IN ($1, $2) AND is_banned IS TRUE
     LIMIT 1`,
    [x, y]
  );
  return r.rows.length > 0;
}

/**
 * All user ids that should be invisible to `userId` (blocked in either direction) — for
 * filtering lists, feeds, and group surfaces.
 */
async function getInvisibleUserIds(userId, db = pool) {
  const id = participantId(userId, 'userId');
  if (id === ABSENT) return [];
  // Bans are moderation-scale, so the list stays small; a banned account's OWN reads
  // still see everyone.
  const r = await db.query(
    prepared('invisible-users', `SELECT blocked_id AS id FROM user_blocks WHERE blocker_id = $1
     UNION
     SELECT blocker_id AS id FROM user_blocks WHERE blocked_id = $1
     UNION
     SELECT id FROM users WHERE is_banned IS TRUE AND id <> $1`),
    [id]
  );
  return r.rows.map((row) => row.id);
}

/**
 * Cached variant for HIGH-FREQUENCY paths (socket typing/location events fire per
 * keystroke or per second).
 */
const blockCache = new Map();
const BLOCK_CACHE_TTL = 30 * 1000;
const BLOCK_CACHE_MAX = 5000;

// One key builder for BOTH the cache write and the invalidation.
function pairKey(a, b) {
  const x = Number(a);
  const y = Number(b);
  if (Number.isFinite(x) && Number.isFinite(y)) return x <= y ? `${x}_${y}` : `${y}_${x}`;
  const [p, q] = [String(a), String(b)].sort();
  return `${p}_${q}`;
}
async function isBlockedBetweenCached(a, b) {
  const x = participantId(a, 'a');
  const y = participantId(b, 'b');
  if (x === ABSENT || y === ABSENT || x === y) return false;
  // Keyed off the NORMALIZED ids now, which is the same normalization isBlockedBetween
  // applies.
  const key = pairKey(x, y);
  const now = Date.now();
  const hit = blockCache.get(key);
  if (hit && now - hit.ts < BLOCK_CACHE_TTL) return hit.blocked;
  const blocked = await isBlockedBetween(x, y);
  // Expire what is stale, then evict oldest-first (same shape as checkin.js's tapCache).
  blockCache.delete(key);
  blockCache.set(key, { ts: now, blocked });
  if (blockCache.size > BLOCK_CACHE_MAX) {
    for (const [k, v] of blockCache) {
      if (now - v.ts >= BLOCK_CACHE_TTL) blockCache.delete(k);
    }
    while (blockCache.size > BLOCK_CACHE_MAX) {
      blockCache.delete(blockCache.keys().next().value);
    }
  }
  return blocked;
}

// Deliberately TOLERANT where the two checks above are strict.
function invalidateBlockCache(a, b) {
  if (!a || !b) return;
  blockCache.delete(pairKey(a, b));
}

// Both doors ask it inside the transaction that seats the member, after `SELECT id FROM
// flocks WHERE id = $1 FOR UPDATE`.
const ROSTER_BLOCK_SQL = `SELECT 1
             FROM flock_members fm
             JOIN user_blocks b
               ON (b.blocker_id = $2 AND b.blocked_id = fm.user_id)
               OR (b.blocked_id = $2 AND b.blocker_id = fm.user_id)
            WHERE fm.flock_id = $1
              AND fm.status = 'accepted'
              AND fm.user_id <> $2
            LIMIT 1`;

// And both answer it the same way.
const ROSTER_BLOCK_REFUSAL = Object.freeze({ error: 'You cannot join this plan.', code: 'CANNOT_JOIN' });

module.exports = {
  isBlockedBetween, isBlockedOrBannedBetween, isBlockedBetweenCached, getInvisibleUserIds, invalidateBlockCache,
  ROSTER_BLOCK_SQL, ROSTER_BLOCK_REFUSAL,
};
// Exposed for __tests__/safetyFlow.test.js.
module.exports.__test = { pairKey, blockCache, BLOCK_CACHE_TTL };
