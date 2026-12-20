// The expiry teardown then could not even sign the phone out properly, because POST
// /logout and the push unregister both sit behind the dead token.

const crypto = require('crypto');
const pool = require('../config/database');
const { signUserToken, tokenVersionOf, currentTokenVersion } = require('../middleware/auth');

// How long a refresh credential lives without being used.
const REFRESH_TOKEN_TTL_DAYS = 60;

const REFRESH_REUSE_GRACE_MS = 2 * 60 * 1000;

// How many rows one pass of the global prune deletes.
const REFRESH_PRUNE_BATCH = 5000;

// A parent expires about a renewal interval before its children, so this keeps one extra
// row per sign-in for about a day, never more.
const PRUNABLE_REFRESH_SQL =
  `rt.expires_at < NOW()
   AND NOT EXISTS (
     SELECT 1 FROM refresh_tokens c WHERE c.parent_id = rt.id AND c.expires_at >= NOW()
   )`;

// 32 random bytes in base64url is exactly 43 characters from this alphabet.
// Anything else is refused before it reaches a hash or a query.
const REFRESH_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

function isRefreshTokenShape(raw) {
  return typeof raw === 'string' && REFRESH_TOKEN_RE.test(raw);
}

function hashRefreshToken(raw) {
  return crypto.createHash('sha256').update(String(raw)).digest('hex');
}

function mintRefreshToken() {
  return crypto.randomBytes(32).toString('base64url');
}

const INSERT_REFRESH_SQL =
  `INSERT INTO refresh_tokens (user_id, family_id, parent_id, token_hash, token_version, auth_time, expires_at)
   VALUES ($1, $2, $3, $4, $5, to_timestamp($6::double precision), NOW() + make_interval(days => $7::int))`;

// Write one credential and return it.
async function insertRefreshToken(db, { userId, familyId, parentId, tokenVersion, authTime }) {
  const raw = mintRefreshToken();
  await db.query(INSERT_REFRESH_SQL, [
    userId, familyId, parentId, hashRefreshToken(raw), tokenVersion, authTime, REFRESH_TOKEN_TTL_DAYS,
  ]);
  return raw;
}

// What a sign-in answers with: the access token, and a refresh credential that starts a
// new family.
async function issueSession(user, { authTime } = {}) {
  const signedIn = Number.isInteger(authTime) && authTime > 0 ? authTime : Math.floor(Date.now() / 1000);
  const token = signUserToken(user, { authTime: signedIn });
  let refreshToken = null;
  try {
    refreshToken = await insertRefreshToken(pool, {
      userId: user.id,
      familyId: crypto.randomUUID(),
      parentId: null,
      tokenVersion: currentTokenVersion(user),
      authTime: signedIn,
    });
  } catch (err) {
    console.error(`[auth] refresh credential not issued for user ${user.id}:`, err.message);
  }
  return refreshToken ? { token, refreshToken } : { token };
}

// Trade a refresh credential for a new access token and its successor.
async function exchangeRefreshToken(raw) {
  if (!isRefreshTokenShape(raw)) return { ok: false, status: 401, reason: 'invalid' };
  const tokenHash = hashRefreshToken(raw);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const located = await client.query(
      'SELECT parent_id FROM refresh_tokens WHERE token_hash = $1',
      [tokenHash]
    );
    if (located.rows[0] && located.rows[0].parent_id !== null) {
      await client.query('SELECT id FROM refresh_tokens WHERE id = $1 FOR UPDATE', [located.rows[0].parent_id]);
    }
    const { rows } = await client.query(
      `SELECT rt.id, rt.user_id, rt.family_id, rt.parent_id, rt.token_version,
              EXTRACT(EPOCH FROM rt.auth_time)::bigint AS auth_time,
              rt.expires_at, rt.rotated_at, rt.revoked_at,
              u.token_version AS current_token_version, u.is_banned
         FROM refresh_tokens rt
         JOIN users u ON u.id = rt.user_id
        WHERE rt.token_hash = $1
        FOR UPDATE OF rt`,
      [tokenHash]
    );
    const row = rows[0];
    if (!row) {
      await client.query('ROLLBACK');
      return { ok: false, status: 401, reason: 'invalid' };
    }

    // A refusal that ends the chain commits the revocation it made; one that
    // does not has written nothing.
    const refuse = async (status, reason, endFamily) => {
      if (endFamily) {
        await client.query(
          'UPDATE refresh_tokens SET revoked_at = NOW() WHERE family_id = $1 AND revoked_at IS NULL',
          [row.family_id]
        );
      }
      await client.query('COMMIT');
      return { ok: false, status, reason, userId: row.user_id };
    };

    if (row.revoked_at) return refuse(401, 'revoked', true);
    if (new Date(row.expires_at).getTime() <= Date.now()) return refuse(401, 'expired', false);
    // Issued before the last token_version bump. Whatever bumped it meant every
    // session to end.
    if (tokenVersionOf(row.token_version) !== tokenVersionOf(row.current_token_version)) {
      return refuse(401, 'revoked', true);
    }
    if (row.is_banned) return refuse(403, 'suspended', true);

    if (row.rotated_at) {
      const used = await client.query(
        'SELECT 1 FROM refresh_tokens WHERE parent_id = $1 AND rotated_at IS NOT NULL LIMIT 1',
        [row.id]
      );
      if (used.rows.length > 0) {
        // The chain moved on from this credential and somebody still holds a copy of it.
        console.warn(`[auth] replayed refresh credential for user ${row.user_id}; ending that sign-in`);
        return refuse(401, 'replayed', true);
      }
      const spentFor = Date.now() - new Date(row.rotated_at).getTime();
      if (spentFor > REFRESH_REUSE_GRACE_MS) {
        // Retire those unused children, so only the one issued now can continue the
        // chain.
        await client.query(
          'UPDATE refresh_tokens SET revoked_at = NOW() WHERE parent_id = $1 AND revoked_at IS NULL',
          [row.id]
        );
      }
    } else {
      if (row.parent_id !== null) {
        // The first use of this credential.
        const forked = await client.query(
          `SELECT 1 FROM refresh_tokens
            WHERE parent_id = $1 AND id <> $2 AND rotated_at IS NOT NULL
            LIMIT 1`,
          [row.parent_id, row.id]
        );
        if (forked.rows.length > 0) {
          console.warn(`[auth] a second answer to one refresh credential was used for user ${row.user_id}; ending that sign-in`);
          return refuse(401, 'replayed', true);
        }
      }
      await client.query('UPDATE refresh_tokens SET rotated_at = NOW() WHERE id = $1', [row.id]);
    }

    const authTime = Number(row.auth_time);
    const tokenVersion = tokenVersionOf(row.current_token_version);
    const refreshToken = await insertRefreshToken(client, {
      userId: row.user_id,
      familyId: row.family_id,
      parentId: row.id,
      tokenVersion,
      authTime,
    });
    await client.query('COMMIT');

    // Rows that expired can never be presented successfully again, so they are only
    // weight.
    pool.query(`DELETE FROM refresh_tokens rt WHERE rt.user_id = $1 AND ${PRUNABLE_REFRESH_SQL}`, [row.user_id])
      .catch((e) => console.warn(`[auth] refresh credential prune failed for user ${row.user_id}:`, e.message));

    return {
      ok: true,
      token: signUserToken({ id: row.user_id, token_version: tokenVersion }, { authTime }),
      refreshToken,
      userId: row.user_id,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// End the sign-in a refresh credential belongs to: every credential in its family, spent
// or not.
async function revokeRefreshFamily(raw, userId) {
  if (!isRefreshTokenShape(raw)) return 0;
  const result = await pool.query(
    `UPDATE refresh_tokens SET revoked_at = NOW()
      WHERE revoked_at IS NULL
        AND user_id = $2
        AND family_id = (SELECT family_id FROM refresh_tokens WHERE token_hash = $1 AND user_id = $2)`,
    [hashRefreshToken(raw), userId]
  );
  return result.rowCount || 0;
}

// Delete credentials that can never be presented successfully again, for every account.
async function pruneExpiredRefreshTokens(batch = REFRESH_PRUNE_BATCH) {
  let total = 0;
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const result = await pool.query(
      `DELETE FROM refresh_tokens
        WHERE id IN (
          SELECT rt.id FROM refresh_tokens rt
           WHERE ${PRUNABLE_REFRESH_SQL}
           ORDER BY rt.expires_at
           LIMIT $1::int
           FOR UPDATE SKIP LOCKED
        )`,
      [batch]
    );
    const deleted = result.rowCount || 0;
    total += deleted;
    if (deleted < batch) return total;
  }
}

module.exports = {
  issueSession,
  exchangeRefreshToken,
  revokeRefreshFamily,
  pruneExpiredRefreshTokens,
  isRefreshTokenShape,
  hashRefreshToken,
  REFRESH_TOKEN_TTL_DAYS,
  REFRESH_REUSE_GRACE_MS,
};
