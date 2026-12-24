// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const express = require('express');

const { realDb } = require('./helpers/toRealDb');

const db = realDb('reviewSeedBudgetRealDb');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-for-review-seed-budget';
delete process.env.FIREBASE_SERVICE_ACCOUNT;
delete process.env.RESEND_API_KEY;

let pool;
let signUserToken;

test.before(async () => {
  pool = await db.start();
  ({ signUserToken } = require('../middleware/auth'));
  const app = express();
  app.use(express.json());
  app.set('io', null);
  app.use('/api/budget', require('../routes/budget'));
  await db.serve(app);
});

test.after(() => db.stop(pool));

async function call(method, url, token, body) {
  return db.call(method, url, body, { Authorization: `Bearer ${token}` });
}

test('the seeded reviewer answers the budget and the group ceiling appears', async () => {
  // The child inherits the embedded DATABASE_URL; dotenv never overrides a set
  // variable, so backend/.env cannot point it anywhere else.
  execFileSync(process.execPath, ['scripts/seed-review-account.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, SEED_REVIEW_CONFIRM: '' },
    stdio: 'pipe',
  });

  const { rows: [reviewer] } = await pool.query(`SELECT * FROM users WHERE email = 'review@flockcorp.com'`);
  const { rows: [flock] } = await pool.query(`SELECT id FROM flocks WHERE creator_id = $1 AND name = 'Friday Night Out'`, [reviewer.id]);
  const members = (await pool.query(`SELECT COUNT(*)::int AS n FROM flock_members WHERE flock_id = $1 AND status = 'accepted'`, [flock.id])).rows[0].n;
  assert.strictEqual(members, 3);
  const token = signUserToken(reviewer);

  const before = await call('GET', `/api/budget/${flock.id}`, token);
  assert.strictEqual(before.status, 200, JSON.stringify(before.body));
  assert.ok(before.body.ceiling == null, `a ceiling showed before the reviewer answered: ${JSON.stringify(before.body)}`);

  const submit = await call('POST', `/api/budget/${flock.id}/submit`, token, { amount: 50 });
  assert.ok([200, 201].includes(submit.status), JSON.stringify(submit.body));

  const after = await call('GET', `/api/budget/${flock.id}`, token);
  assert.strictEqual(after.status, 200, JSON.stringify(after.body));
  assert.ok(after.body.ceiling != null, `no ceiling after the third amount: ${JSON.stringify(after.body)}`);
  // Nobody's number is ever in the response, only the group figure.
  assert.ok(!JSON.stringify(after.body).includes('"amount":60'), JSON.stringify(after.body));
});

test('re-running the seed leaves one demo flock with the same three members', async () => {
  execFileSync(process.execPath, ['scripts/seed-review-account.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, SEED_REVIEW_CONFIRM: '' },
    stdio: 'pipe',
  });
  const { rows } = await pool.query(
    `SELECT f.id, COUNT(m.*)::int AS n FROM flocks f JOIN flock_members m ON m.flock_id = f.id
      WHERE f.name = 'Friday Night Out' GROUP BY f.id`
  );
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].n, 3);
});
