// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');
const { Pool } = require('pg');
const EP = require('embedded-postgres');
const EmbeddedPostgres = EP.default || EP;
const {
  pickEmbeddedPgPort, createEmbeddedPostgres, startEmbeddedPostgres,
} = require('./helpers/embeddedPgPort');
const { removeTempDir } = require('./helpers/removeTempDir');

const { CONTENT_TEXT_SQL } = require('../routes/admin').__test;

// This suite boots its own embedded Postgres, so its port must be distinct from
// e2e-local.js's 59595 and from every sibling suite that does the same.
const PG_PORT = pickEmbeddedPgPort('moderationProfileBio');
let pg;
let pool;
let dataDir;

// The excerpt as the queue asks for it: the expression, aliased, over users.
const excerptFor = async (userId) => {
  const { rows } = await pool.query(
    `SELECT ${CONTENT_TEXT_SQL.profile('pu')} AS content_text
       FROM users pu WHERE pu.id = $1`,
    [userId]
  );
  return rows[0].content_text;
};

const makeUser = async ({ email, name, bio = null, interests = null }) => {
  const { rows } = await pool.query(
    `INSERT INTO users (email, password, name, bio, interests)
     VALUES ($1, 'x', $2, $3, $4) RETURNING id`,
    [email, name, bio, interests]
  );
  return rows[0].id;
};

test.before(async () => {
  dataDir = path.join(os.tmpdir(), 'flock-modbio-pg-' + process.pid);
  pg = createEmbeddedPostgres(EmbeddedPostgres, {
    suite: 'moderationProfileBio', port: PG_PORT, databaseDir: dataDir,
  });
  // Not pg.start(): the wrapper turns embedded-postgres's bare reject() into an
  // error that names the suite, the port, and whether an orphan is holding it.
  await startEmbeddedPostgres(pg);
  await pg.createDatabase('flock_modbio_test');

  pool = new Pool({
    connectionString: `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/flock_modbio_test`,
  });

  const { migrate } = require('../db/migrate');
  await migrate(pool);
});

test.after(async () => {
  if (pool) await pool.end().catch(() => {});
  if (pg) await pg.stop().catch(() => {});
  removeTempDir(dataDir, 'moderationProfileBio');
});

test('users.bio exists, so the comment that denied it cannot be restored', async () => {
  const { rows } = await pool.query(
    `SELECT column_name FROM information_schema.columns
      WHERE table_name = 'users' AND column_name = 'bio'`
  );
  assert.strictEqual(rows.length, 1, 'migration 026 must still add users.bio');
});

test('a reported profile reaches the moderator WITH its bio', async () => {
  const bio = 'text me at 555-0100 for a good time';
  const id = await makeUser({
    email: 'bio-carrier@example.com', name: 'Bio Carrier',
    bio, interests: ['hiking'],
  });

  const excerpt = await excerptFor(id);

  // The assertion that fails on the pre-2026-08-18 expression.
  assert.ok(
    excerpt.includes(bio),
    `the reported bio must be in the excerpt, got: ${JSON.stringify(excerpt)}`
  );
  assert.ok(excerpt.includes('Bio Carrier'), 'name must survive');
  assert.ok(excerpt.includes('hiking'), 'interests must survive');
});

test('a bio-only profile is not reported as having no text', async () => {
  // The worst case: nothing but the offending bio.
  const bio = 'slur goes here, and this is the entire reason for the report';
  const id = await makeUser({ email: 'bio-only@example.com', name: 'B', bio });

  const excerpt = await excerptFor(id);
  assert.ok(excerpt.includes(bio), 'a bio-only profile must still show its bio');
});

test('an empty or absent bio adds no separator noise', async () => {
  // NULLIF(bio, '') keeps CONCAT_WS from emitting a trailing ' / ' for the
  // accounts — most of them — that never wrote one.
  const nullBio = await makeUser({
    email: 'no-bio@example.com', name: 'No Bio', interests: ['chess'],
  });
  const emptyBio = await makeUser({
    email: 'empty-bio@example.com', name: 'Empty Bio', bio: '', interests: ['chess'],
  });

  for (const [label, id] of [['null', nullBio], ['empty string', emptyBio]]) {
    const excerpt = await excerptFor(id);
    assert.ok(!excerpt.endsWith('/'), `${label} bio must not leave a dangling separator: ${excerpt}`);
    assert.ok(!excerpt.includes('/  /'), `${label} bio must not leave an empty slot: ${excerpt}`);
    assert.ok(excerpt.includes('chess'), `${label} bio must not eat the interests`);
  }
});

test('a profile with nothing at all is still NULL, not an empty string', async () => {
  // The outer NULLIF is what makes the queue render "No text on this item"
  // rather than a blank row, so it has to survive the added field.
  const id = await makeUser({ email: 'blank@example.com', name: '' });
  const excerpt = await excerptFor(id);
  assert.strictEqual(excerpt, null, 'a wholly empty profile must come back NULL');
});

test('every field the person card serves a stranger is in the excerpt', async () => {
  // The rule this file exists to enforce, stated as a rule rather than as three cases:
  // GET /api/users/:id/card returns id, name, profile_image_url and bio.
  const sql = CONTENT_TEXT_SQL.profile('pu');
  for (const field of ['name', 'bio', 'interests']) {
    assert.ok(
      sql.includes(`pu.${field}`),
      `CONTENT_TEXT_SQL.profile must read pu.${field}; a new visible field needs adding here too`
    );
  }
});
