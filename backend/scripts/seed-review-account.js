// Run: node scripts/seed-review-account.js
// Uses DATABASE_URL — point it at your LOCAL Postgres for E2E, or staging for the
// reviewer build. NEVER run against prod casually (it writes rows).
require('dotenv').config();
const bcrypt = require('bcryptjs');
const pool = require('../config/database');

// A local database runs with no ceremony (this is also the E2E fixture, and
// scripts/e2e-local.js points DATABASE_URL at its embedded Postgres).
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '']);

// The PG* fallback is resolved here and judged by the same rule.
function resolveTargetHost() {
  const url = process.env.DATABASE_URL;
  if (url) {
    try {
      return { host: new URL(url).hostname.toLowerCase(), shown: url.replace(/\/\/[^@]*@/, '//***@') };
    } catch (_) {
      return { host: null, shown: '<unparseable DATABASE_URL>' };
    }
  }
  // No DATABASE_URL: pg reads PGHOST (default: the local socket / localhost).
  const pgHost = (process.env.PGHOST || '').trim().toLowerCase();
  return { host: pgHost, shown: pgHost ? `PGHOST=${pgHost}` : 'the local default (no DATABASE_URL, no PGHOST)' };
}

const target = resolveTargetHost();
const isLocal = target.host !== null && LOCAL_HOSTS.has(target.host);

if (!isLocal && process.env.SEED_REVIEW_CONFIRM !== '1') {
  console.error(
    '\nRefusing to seed: the database this would write to is not local.\n' +
    `  target: ${target.shown}\n\n` +
    'This script writes accounts whose passwords are committed to this repo, and\n' +
    'deletes the seed flock. If this really is the staging/reviewer database, re-run as:\n\n' +
    '  SEED_REVIEW_CONFIRM=1 node scripts/seed-review-account.js\n'
  );
  process.exit(1);
}

// These defaults are LOCAL FIXTURES ONLY.
const REVIEWER_PASSWORD = process.env.SEED_REVIEWER_PASSWORD || 'ReviewPass123';
const BUDDY_PASSWORD = process.env.SEED_BUDDY_PASSWORD || 'BuddyPass123';

async function upsertUser(email, name, password, dob) {
  const hash = await bcrypt.hash(password, 10);
  const r = await pool.query(
    // The UPDATE branch mirrors the INSERT branch on every column that decides whether
    // the app will let this account do anything.
    `INSERT INTO users (email, password, name, terms_accepted_at, date_of_birth, email_verified, verified_email)
     VALUES ($1, $2, $3, NOW(), $4, TRUE, $1)
     ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name, password = EXCLUDED.password,
       email_verified = TRUE, verified_email = EXCLUDED.email,
       date_of_birth = EXCLUDED.date_of_birth,
       terms_accepted_at = COALESCE(users.terms_accepted_at, EXCLUDED.terms_accepted_at),
       is_banned = FALSE, banned_at = NULL
     RETURNING id`,
    [email, hash, name, dob]
  );
  return r.rows[0].id;
}

(async () => {
  try {
    const reviewer = await upsertUser('review@flockcorp.com', 'App Reviewer', REVIEWER_PASSWORD, '2000-01-01');
    const buddy = await upsertUser('buddy@flockcorp.com', 'Sam Buddy', BUDDY_PASSWORD, '1999-05-05');
    // A third member, so the budget can be shown working.
    const third = await upsertUser('jordan@flockcorp.com', 'Jordan Lee', BUDDY_PASSWORD, '2000-03-14');

    // Friendship (accepted) so the reviewer has someone to block.
    await pool.query(
      `INSERT INTO friendships (requester_id, addressee_id, status) VALUES ($1, $2, 'accepted')
       ON CONFLICT (requester_id, addressee_id) DO UPDATE SET status = 'accepted'`,
      [buddy, reviewer]
    );

    // Fresh flock owned by reviewer (idempotent: clear prior seed flock first).
    await pool.query(`DELETE FROM flocks WHERE creator_id = $1 AND name = 'Friday Night Out'`, [reviewer]);
    // Budget matching on, as a creator turns it on at creation (routes/flocks.js);
    // without it every budget route answers "not enabled for this flock".
    const f = await pool.query(
      `INSERT INTO flocks (name, creator_id, budget_enabled, budget_context) VALUES ($1, $2, true, $3) RETURNING id`,
      ['Friday Night Out', reviewer, 'Dinner and drinks']
    );
    const flockId = f.rows[0].id;
    await pool.query(
      `INSERT INTO flock_members (flock_id, user_id, status) VALUES ($1,$2,'accepted'),($1,$3,'accepted'),($1,$4,'accepted')`,
      [flockId, reviewer, buddy, third]
    );
    await pool.query(
      `INSERT INTO budget_submissions (flock_id, user_id, amount, skipped) VALUES ($1,$2,40,false),($1,$3,60,false)`,
      [flockId, buddy, third]
    );

    // Reportable content from the buddy: flock messages + a DM.
    await pool.query(
      `INSERT INTO messages (flock_id, sender_id, message_text, message_type) VALUES
        ($1,$2,'hey everyone! down for tonight?','text'),
        ($1,$2,'this is a sample message you can report','text')`,
      [flockId, buddy]
    );
    await pool.query(
      `INSERT INTO direct_messages (sender_id, receiver_id, message_text, message_type)
       VALUES ($1,$2,'hey! sample DM — you can report this or block me','text')`,
      [buddy, reviewer]
    );

    console.log('Seeded review account:');
    console.log('  reviewer  : review@flockcorp.com / ' + REVIEWER_PASSWORD + '   (id ' + reviewer + ')');
    console.log('  buddy     : buddy@flockcorp.com  (block/report this user) (id ' + buddy + ')');
    console.log('  third     : jordan@flockcorp.com (id ' + third + ')');
    console.log('  flock #' + flockId + ' "Friday Night Out": 3 members, 2 budget amounts in (the reviewer\'s publishes the ceiling), 2 reportable messages + 1 DM from buddy');
    console.log('  admin console: log in as the admin account, open /admin/moderation');
    process.exit(0);
  } catch (e) {
    console.error('Seed failed:', e.message);
    process.exit(1);
  }
})();
