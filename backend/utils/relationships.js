// It lives here so both transports can share one definition.

const pool = require('../config/database');

/**
 * True when `userId` and `otherId` have an accepted friendship, or have already exchanged
 * at least one DM.
 */
async function hasDmRelationship(userId, otherId) {
  const a = Number(userId);
  const b = Number(otherId);
  if (!Number.isInteger(a) || !Number.isInteger(b) || a === b) return false;
  // Removing your own reaction is split in two.
  const r = await pool.query(
    `SELECT 1 WHERE EXISTS (
       SELECT 1 FROM friendships
       WHERE status = 'accepted'
         AND ((requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1))
     ) AND NOT EXISTS (SELECT 1 FROM users bu WHERE bu.id = $2 AND bu.is_banned IS TRUE)
     OR EXISTS (
       SELECT 1 FROM direct_messages
       WHERE (sender_id = $1 AND receiver_id = $2) OR (sender_id = $2 AND receiver_id = $1)
     ) AND NOT EXISTS (SELECT 1 FROM users bu WHERE bu.id = $2 AND bu.is_banned IS TRUE)`,
    [a, b]
  );
  return r.rows.length > 0;
}

// sockets/handlers.js also invalidates the pair the moment it persists a DM, so the
// ordinary "you just messaged someone new" path does not wait out the TTL at all.
const relationshipCache = new Map();
const RELATIONSHIP_CACHE_TTL = 30 * 1000;
const RELATIONSHIP_CACHE_MAX = 5000;

function relationshipKey(a, b) {
  return a <= b ? `${a}_${b}` : `${b}_${a}`;
}

function readableParticipants(a, b) {
  const x = Number(a);
  const y = Number(b);
  if (!Number.isInteger(x) || !Number.isInteger(y) || x === y) return null;
  return [x, y];
}

async function hasDmRelationshipCached(userId, otherId) {
  const pair = readableParticipants(userId, otherId);
  // Nothing unreadable may reach the cache.
  if (!pair) return false;
  const key = relationshipKey(pair[0], pair[1]);
  const now = Date.now();
  const hit = relationshipCache.get(key);
  if (hit && now - hit.ts < RELATIONSHIP_CACHE_TTL) return hit.connected;
  const connected = await hasDmRelationship(pair[0], pair[1]);
  // Delete-then-set so insertion order is least-recently-written, which is what
  // makes the eviction below oldest-first. Same shape as blocks.js.
  relationshipCache.delete(key);
  relationshipCache.set(key, { ts: now, connected });
  if (relationshipCache.size > RELATIONSHIP_CACHE_MAX) {
    for (const [k, v] of relationshipCache) {
      if (now - v.ts >= RELATIONSHIP_CACHE_TTL) relationshipCache.delete(k);
    }
    while (relationshipCache.size > RELATIONSHIP_CACHE_MAX) {
      relationshipCache.delete(relationshipCache.keys().next().value);
    }
  }
  return connected;
}

// Call after a DM is persisted between two accounts: that row is what CREATES the
// relationship, so a cached "no" from seconds earlier is now wrong.
function invalidateDmRelationshipCache(a, b) {
  const pair = readableParticipants(a, b);
  if (!pair) return;
  relationshipCache.delete(relationshipKey(pair[0], pair[1]));
}

// One answer for "no such user" and "not connected to you", so neither can be
// read off the other. Phrased for the case a real person will hit.
const NOT_CONNECTED_MESSAGE = "You can only do that with people you're connected with.";

// So every difference is now a named argument with a reason attached, and there is one
// place to change when the rule changes.

const SQL_IDENTIFIER = /^[a-z_][a-z0-9_]*$/i;
const SQL_PLACEHOLDER = /^\$[1-9][0-9]*$/;

function assertIdentifier(value, what) {
  if (typeof value !== 'string' || !SQL_IDENTIFIER.test(value)) {
    throw new Error(`storyVisibilitySql: ${what} must be a bare SQL identifier, got ${JSON.stringify(value)}`);
  }
}

function assertPlaceholder(value) {
  if (typeof value !== 'string' || !SQL_PLACEHOLDER.test(value)) {
    throw new Error(`storyVisibilitySql: viewer must be a bind placeholder like "$1", got ${JSON.stringify(value)}`);
  }
}

/** The story visibility predicate, as a SQL fragment with no leading AND. */
function storyVisibilitySql(options = {}) {
  const {
    story = 's',
    viewer = '$1',
    includeOwn = true,
    excludeHidden = true,
    excludeBannedAuthor = true,
    authorAlias = null,
  } = options;

  assertIdentifier(story, 'story alias');
  assertPlaceholder(viewer);
  if (authorAlias !== null) assertIdentifier(authorAlias, 'author alias');

  const s = story;
  const me = viewer;

  const parts = [`${s}.expires_at > NOW()`];

  if (excludeHidden) parts.push(`${s}.is_hidden IS NOT TRUE`);

  if (excludeBannedAuthor) {
    parts.push(authorAlias
      ? `${authorAlias}.is_banned IS NOT TRUE`
      : `NOT EXISTS (SELECT 1 FROM users ban_u WHERE ban_u.id = ${s}.user_id AND ban_u.is_banned IS TRUE)`);
  }

  parts.push(
    `NOT EXISTS (
             SELECT 1 FROM user_blocks b
             WHERE (b.blocker_id = ${me} AND b.blocked_id = ${s}.user_id)
                OR (b.blocker_id = ${s}.user_id AND b.blocked_id = ${me})
           )`
  );

  const reach = [];
  if (includeOwn) reach.push(`${s}.user_id = ${me}`);
  reach.push(
    `${s}.user_id IN (
               SELECT CASE WHEN requester_id = ${me} THEN addressee_id ELSE requester_id END
               FROM friendships WHERE (requester_id = ${me} OR addressee_id = ${me}) AND status = 'accepted'
             )`
  );
  reach.push(
    `${s}.user_id IN (
               SELECT fm2.user_id FROM flock_members fm1
               JOIN flock_members fm2 ON fm2.flock_id = fm1.flock_id AND fm2.user_id != ${me} AND fm2.status = 'accepted'
               WHERE fm1.user_id = ${me} AND fm1.status = 'accepted'
             )`
  );
  parts.push(`(\n             ${reach.join('\n             OR ')}\n           )`);

  return parts.join('\n           AND ');
}

module.exports = {
  hasDmRelationship,
  hasDmRelationshipCached,
  invalidateDmRelationshipCache,
  NOT_CONNECTED_MESSAGE,
  storyVisibilitySql,
};

// Exposed so the socket tests can start from a known-empty cache, the way
// __resetRateLimiters does for the event buckets.
module.exports.__test = { relationshipCache, RELATIONSHIP_CACHE_TTL };
