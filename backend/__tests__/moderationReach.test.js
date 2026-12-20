// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');

process.env.JWT_SECRET = 'moderation-reach-test-secret';

const pool = require('../config/database');

let handlers = [];
let log = [];
let emitted = [];

function dispatch(sql, params) {
  log.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), params });
  for (const [re, fn] of handlers) {
    if (re.test(sql)) {
      const out = fn(params || [], String(sql));
      return Promise.resolve(out === undefined ? { rows: [], rowCount: 0 } : out);
    }
  }
  return Promise.reject(new Error(`unscripted query: ${String(sql).replace(/\s+/g, ' ').slice(0, 160)}`));
}

pool.query = (sql, params) => dispatch(sql, params);
pool.connect = async () => ({
  query: (sql, params) => {
    if (/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(sql) || String(sql).includes('pg_advisory_xact_lock')) {
      log.push({ sql: String(sql).trim(), params: null });
      return Promise.resolve({ rows: [] });
    }
    // The reports a moderation action locks before anything else
    // (routes/admin.js, MODERATION_REPORT_LOCKS_SQL). Nothing reads the rows.
    if (/^\s*SELECT id, reported_user_id FROM content_reports[\s\S]*FOR UPDATE\s*$/i.test(sql)) {
      log.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), params });
      return Promise.resolve({ rows: [] });
    }
    return dispatch(sql, params);
  },
  release: () => {},
});

const fakeIo = {
  to(room) {
    return {
      emit: (event, payload) => {
        emitted.push({ room, event, payload });
        log.push({ sql: `EMIT ${event} -> ${room}`, params: null });
      },
    };
  },
  in() { return { disconnectSockets: () => {} }; },
};

// Patched before the routers are required: both destructure `authenticate` at
// require time and mount it with router.use.
const authMod = require('../middleware/auth');
let CURRENT_USER = { id: 99, name: 'Mod', role: 'admin' };
authMod.authenticate = (req, _res, next) => { req.user = CURRENT_USER; next(); };

const adminRouter = require('../routes/admin');
const moderationRouter = require('../routes/moderation');
const { storyVisibilitySql } = require('../utils/relationships');
const { VALID_CONTENT_TYPES } = moderationRouter.__test;

const app = express();
app.use(express.json());
app.set('io', fakeIo);
app.use('/api/admin', adminRouter);
app.use('/api', moderationRouter);

let base;
const server = http.createServer(app);
test.before(() => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => {
    base = `http://127.0.0.1:${server.address().port}`;
    resolve();
  });
}));
test.after(() => new Promise((resolve) => {
  server.close(() => resolve());
  pool.end?.().catch(() => {});
}));

test.beforeEach(() => {
  handlers = [];
  log = [];
  emitted = [];
  CURRENT_USER = { id: 99, name: 'Mod', role: 'admin' };
});

async function call(method, path_, body, headers = {}) {
  const res = await fetch(base + path_, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, body: json, text, headers: res.headers };
}

const ran = (re) => log.filter((q) => re.test(q.sql));

const SRC = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const ADMIN_SRC = SRC('routes', 'admin.js');
const MODERATION_SRC = SRC('routes', 'moderation.js');
const STORIES_SRC = SRC('routes', 'stories.js');
const MIGRATIONS_DIR = path.join(__dirname, '..', 'migrations');

// Strip line comments and collapse whitespace, so an assertion is about SQL
// rather than about how it was laid out.
const sqlText = (s) => s.replace(/^\s*--.*$/gm, '').replace(/\s+/g, ' ').trim();

// Balanced-paren scan rather than a regex, because the clause contains parentheses of its
// own.
function blockClause(sql) {
  const flat = sqlText(sql);
  const at = flat.indexOf('FROM user_blocks');
  assert.ok(at > 0, 'the story predicate must consult user_blocks');
  const open = flat.lastIndexOf('(', at);
  let depth = 0;
  let end = open;
  for (; end < flat.length; end += 1) {
    if (flat[end] === '(') depth += 1;
    else if (flat[end] === ')') { depth -= 1; if (depth === 0) break; }
  }
  return flat.slice(open + 1, end).trim();
}

// The OR-terms of a clause, as a set, so reordering and reformatting them does
// not move the answer.
function orTerms(clause) {
  const at = clause.toUpperCase().indexOf(' WHERE ');
  assert.ok(at > 0, 'expected a WHERE clause');
  return new Set(clause.slice(at + ' WHERE '.length).split(/\s+OR\s+/i).map((t) => t.trim()).filter(Boolean));
}

// Swap the two people the block clause is about: the viewer's bind placeholder and the
// story author's column.
function swapSides(clause, viewer) {
  return clause.split(viewer).join('\u0000').split('s.user_id').join(viewer).split('\u0000').join('s.user_id');
}

function assertMutualBlock(sql, viewer) {
  const clause = blockClause(sql);
  const terms = orTerms(clause);
  assert.ok(terms.size >= 2, 'one term cannot name both directions of a mutual block');
  assert.deepStrictEqual(terms, orTerms(swapSides(clause, viewer)),
    'the block clause must read the same with the viewer and the author swapped. As written, one '
    + "of the two can still see the other's stories after the block");
}

// Migration files in this repo carry long prose headers that quote the very statements
// they run.
const sqlBody = (file) => fs.readFileSync(file, 'utf8').replace(/^\s*--.*$/gm, '');


// The takedown map is a route-private constant, read out of the source so this
// guard cannot drift by someone exporting a second copy.
function takedownTargets() {
  const start = ADMIN_SRC.indexOf('const TAKEDOWN_TARGETS = {');
  assert.ok(start > 0, 'TAKEDOWN_TARGETS must still be a literal object in routes/admin.js');
  const body = ADMIN_SRC.slice(start, ADMIN_SRC.indexOf('\n};', start));
  const out = new Map();
  for (const m of body.matchAll(/^\s{2}([a-z_]+):\s*\{\s*table:\s*'([a-z_]+)'/gm)) out.set(m[1], m[2]);
  return out;
}

test('every reportable type with a row behind it has a takedown target', () => {
  // A type that reaches the queue and cannot be acted on is a report button that does
  // nothing, which is exactly what Guideline 1.2 forbids.
  const targets = takedownTargets();
  const missing = VALID_CONTENT_TYPES.filter((t) => t !== 'profile' && !targets.has(t));
  assert.deepStrictEqual(missing, [],
    `routes/moderation.js accepts ${missing.join(', ')} and routes/admin.js cannot take it down. ` +
    'Add the TAKEDOWN_TARGETS entry and the is_hidden column in the same commit.');
});

test('every takedown target is a type somebody can actually report', () => {
  // The other direction, which is how you end up with a table that only a
  // moderator can hide and no user can flag.
  const targets = takedownTargets();
  const orphans = [...targets.keys()].filter((t) => !VALID_CONTENT_TYPES.includes(t));
  assert.deepStrictEqual(orphans, [],
    `routes/admin.js can hide ${orphans.join(', ')} but no report can name it`);
});

test("'profile' is the only reportable type with no row to hide, and it is handled", () => {
  const targets = takedownTargets();
  assert.ok(!targets.has('profile'), 'a profile report has no content row');
  // And the route must refuse it loudly rather than claim success — an earlier change.
  assert.match(ADMIN_SRC, /A profile report has no content to \$\{hiding \? 'hide' : 'restore'\}/);
});

test('every reportable type is rendered by the moderation queue', () => {
  // A takedown target that the queue cannot display is a moderator being asked
  // to act on an id. Each type must have a branch in the LATERAL.
  const missing = VALID_CONTENT_TYPES.filter(
    (t) => !ADMIN_SRC.includes(`r.content_type = '${t}'`)
  );
  assert.deepStrictEqual(missing, [],
    `GET /api/admin/reports shows no content for ${missing.join(', ')}: the card renders an id and two buttons`);
});

test('every table a takedown writes to has an is_hidden column in the migrations', () => {
  const sql = fs.readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql')).sort()
    .map((f) => sqlBody(path.join(MIGRATIONS_DIR, f)))
    .join('\n');
  for (const table of new Set(takedownTargets().values())) {
    const inAlter = new RegExp(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS is_hidden`, 'i').test(sql);
    const created = new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\(([\\s\\S]*?)\\n\\s*\\);`, 'i').exec(sql);
    const inCreate = !!(created && /is_hidden/i.test(created[1]));
    assert.ok(inAlter || inCreate,
      `${table} is a takedown target and no migration gives it is_hidden`);
  }
});


const MIGRATION_019 = path.join(MIGRATIONS_DIR, '019_venue_event_moderation.sql');

test('019 exists, claims its number alone, and does not renumber its neighbours', () => {
  assert.ok(fs.existsSync(MIGRATION_019));
  const nineteens = fs.readdirSync(MIGRATIONS_DIR).filter((f) => /^019[_.]/.test(f));
  assert.deepStrictEqual(nineteens, ['019_venue_event_moderation.sql']);
  // 018 is still the file 018 was, so an already-migrated database does not
  // re-run something under a name it has recorded.
  assert.ok(fs.existsSync(path.join(MIGRATIONS_DIR, '018_stories_report_indexes.sql')));
});

test('019 gives venue_events the takedown column its siblings have', () => {
  const sql = sqlBody(MIGRATION_019);
  assert.match(sql, /ALTER TABLE venue_events ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN DEFAULT false/);
});

test('the newest report CHECK accepts every type the route accepts, keeping every older type', () => {
  // The newest migration that re-adds the constraint is the one in force: 019
  // added venue_event, 114 venue_reply.
  const dir = path.join(__dirname, '..', 'migrations');
  const latest = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()
    .filter((f) => sqlBody(path.join(dir, f)).includes('ADD CONSTRAINT content_reports_content_type_check'))
    .pop();
  const sql = sqlBody(path.join(dir, latest));
  const check = sql.slice(sql.indexOf('ADD CONSTRAINT content_reports_content_type_check'));
  const values = new Set([...check.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]));
  for (const t of VALID_CONTENT_TYPES) {
    assert.ok(values.has(t), `${t} is accepted by the route and refused by ${latest}'s constraint`);
  }
  assert.ok(values.has('venue_event'), 'venue_event must not be dropped');
  // A narrowing constraint would fail on rows that already exist.
  for (const kept of ['flock_message', 'dm', 'profile', 'story', 'venue_review', 'venue_promotion', 'guest_rsvp']) {
    assert.ok(values.has(kept), `${kept} must not be dropped`);
  }
});

test('019 drops before it adds, and does not swallow its own failure', () => {
  const body = sqlBody(MIGRATION_019);
  assert.match(body, /DROP CONSTRAINT IF EXISTS content_reports_content_type_check/);
  assert.ok(body.indexOf('DROP CONSTRAINT') < body.indexOf('ADD CONSTRAINT'),
    'ADD before DROP leaves the seven-value constraint in place');
  // 017's reasoning: db/migrate.js records the file as applied either way, so a
  // swallowed ALTER marks the fix done while the old constraint stands.
  assert.ok(!/EXCEPTION\s+WHEN/i.test(body));
});


function reportRow(contentType, over = {}) {
  return { id: 7, content_type: contentType, content_id: 55, reported_user_id: 3, reporter_id: 4, status: 'open', ...over };
}

test('a venue event can be reported, and the report reaches the queue', async () => {
  handlers = [
    [/FROM venue_events/, () => ({ rows: [{ sender_id: 12, is_hidden: false }], rowCount: 1 })],
    [/SELECT id, status, created_at FROM content_reports/, () => ({ rows: [] })],
    [/INSERT INTO content_reports/, () => ({ rows: [{ id: 1, status: 'open', created_at: 'now' }], rowCount: 1 })],
  ];
  const res = await call('POST', '/api/reports', {
    content_type: 'venue_event', content_id: 55, reported_user_id: 12, reason: 'hate',
  });
  assert.strictEqual(res.status, 201, res.text);
  assert.strictEqual(ran(/INSERT INTO content_reports/).length, 1);
});

test('a venue event report checks the row exists before it is filed', async () => {
  handlers = [[/FROM venue_events/, () => ({ rows: [], rowCount: 0 })]];
  const res = await call('POST', '/api/reports', {
    content_type: 'venue_event', content_id: 999, reason: 'spam',
  });
  assert.strictEqual(res.status, 400);
  assert.strictEqual(ran(/INSERT INTO content_reports/).length, 0,
    'a report naming nothing is unactionable in the queue');
});

test('a venue event already taken down answers success, in the same words as a fresh report', async () => {
  // An earlier change's rule, applied to the new type: two people reporting the same
  // thing seconds apart must not have the second one told it does not exist.
  handlers = [[/FROM venue_events/, () => ({ rows: [{ sender_id: 12, is_hidden: true }], rowCount: 1 })]];
  const res = await call('POST', '/api/reports', {
    content_type: 'venue_event', content_id: 55, reason: 'spam',
  });
  assert.strictEqual(res.status, 201);
  assert.strictEqual(res.body.message, moderationRouter.__test.REPORT_ACCEPTED);
  assert.strictEqual(ran(/INSERT INTO content_reports/).length, 0);
});

test('a venue event can be hidden and restored, and the owner is told', async () => {
  for (const action of ['hide', 'unhide']) {
    handlers = [
      [/SELECT \* FROM content_reports WHERE id/, () => ({ rows: [reportRow('venue_event')], rowCount: 1 })],
      [/UPDATE venue_events SET is_hidden/, () => ({ rows: [{ flock_id: null, notify_a: 12, notify_b: null }], rowCount: 1 })],
      [/UPDATE content_reports SET status/, () => ({ rows: [], rowCount: 1 })],
      [/INSERT INTO moderation_actions/, () => ({ rows: [{ id: 1 }], rowCount: 1 })],
    ];
    log = [];
    emitted = [];
    // eslint-disable-next-line no-await-in-loop
    const res = await call('PUT', '/api/admin/reports/7', { action });
    assert.strictEqual(res.status, 200, `${action}: ${res.text}`);
    assert.strictEqual(ran(/UPDATE venue_events SET is_hidden/)[0].params[0], action === 'hide');
    assert.deepStrictEqual(emitted.map((e) => e.room), ['user:12']);
    assert.strictEqual(emitted[0].event, action === 'hide' ? 'content_removed' : 'content_restored');
  }
});


const STORY_DATA_URL = `data:image/png;base64,${'A'.repeat(4000)}`;

// The happy paths script it; the refusal paths deliberately do not, which doubles as
// proof that a refusal writes no row.
const evidenceAudit = () => [/INSERT INTO moderation_actions/, () => ({ rows: [{ id: 1 }], rowCount: 1 })];

test('the queue still withholds inline images, and now says one is waiting', () => {
  // Inlining 200 story photos is a hundred-megabyte response; withholding them SILENTLY
  // is a blank card.
  const selectStart = ADMIN_SRC.indexOf('SELECT r.*');
  const joinStart = ADMIN_SRC.indexOf('LEFT JOIN LATERAL');
  assert.ok(selectStart > 0 && joinStart > selectStart, 'the queue query is not where this test thinks it is');
  const listSql = ADMIN_SRC.slice(selectStart, joinStart);
  // Matched on the AS clause, not the bare word: the paragraph explaining this
  // sits in the same slice, so a looser pattern passes on the comment alone.
  assert.match(listSql, /\bAS content_image_deferred\b/,
    'the list must tell the console there is an image it did not send');
  assert.match(listSql, /THEN NULL ELSE c\.image_url END AS content_image_url/,
    'hosted URLs still inline; the data: cap is what makes the queue a queue');
  assert.match(ADMIN_SRC, /router\.get\('\/reports\/:id\/image'/,
    'the flag is a promise that a fetch endpoint exists');
});

test('a reported story photo is retrievable in full, one report at a time', async () => {
  // THE BUG: this was unreachable. The queue nulled the data URL and there was
  // no other route, so "nudity" filed against a photo arrived with no photo.
  handlers = [
    [/SELECT id, content_type, content_id, reported_user_id FROM content_reports/, () => ({
      rows: [reportRow('story')], rowCount: 1,
    })],
    [/SELECT image_url AS image_url FROM stories/, () => ({ rows: [{ image_url: STORY_DATA_URL }], rowCount: 1 })],
    evidenceAudit(),
  ];
  const res = await call('GET', '/api/admin/reports/7/image');
  assert.strictEqual(res.status, 200, res.text);
  assert.strictEqual(res.body.imageUrl, STORY_DATA_URL, 'the whole image, not a truncated one');
  assert.strictEqual(res.body.contentType, 'story');
  assert.strictEqual(res.body.contentId, 55);
});

test('the image lookup does NOT filter takedowns, so an un-hide can be judged', async () => {
  handlers = [
    [/FROM content_reports/, () => ({ rows: [reportRow('flock_message')], rowCount: 1 })],
    [/FROM messages/, () => ({ rows: [{ image_url: STORY_DATA_URL }], rowCount: 1 })],
    evidenceAudit(),
  ];
  await call('GET', '/api/admin/reports/7/image');
  const lookup = ran(/FROM messages/)[0];
  assert.ok(!/is_hidden/.test(lookup.sql),
    'a moderator reversing their own takedown has to be able to see what they took down');
});

test('reported UGC is never handed to a cache', async () => {
  handlers = [
    [/FROM content_reports/, () => ({ rows: [reportRow('story')], rowCount: 1 })],
    [/FROM stories/, () => ({ rows: [{ image_url: STORY_DATA_URL }], rowCount: 1 })],
    evidenceAudit(),
  ];
  const res = await call('GET', '/api/admin/reports/7/image');
  assert.match(String(res.headers.get('cache-control')), /no-store/);
});

test('a profile report serves the avatar, keyed on the reported USER not a content id', async () => {
  // A profile report carries no content_id at all, so keying this on content_id
  // would have answered "no image" for every one of them.
  handlers = [
    [/FROM content_reports/, () => ({ rows: [reportRow('profile', { content_id: null, reported_user_id: 42 })], rowCount: 1 })],
    [/FROM users WHERE id = \$1/, () => ({ rows: [{ image_url: 'data:image/jpeg;base64,ZZZZ' }], rowCount: 1 })],
    evidenceAudit(),
  ];
  const res = await call('GET', '/api/admin/reports/7/image');
  assert.strictEqual(res.status, 200, res.text);
  assert.strictEqual(res.body.imageUrl, 'data:image/jpeg;base64,ZZZZ');
  const lookup = ran(/FROM users WHERE id/)[0];
  assert.strictEqual(lookup.params[0], 42, 'the row id is reported_user_id');
  assert.match(lookup.sql, /profile_image_url AS image_url/);
});

test('the profile card in the queue carries the profile, not just an account id', async () => {
  assert.match(ADMIN_SRC, /FROM users pu WHERE r\.content_type = 'profile' AND pu\.id = r\.reported_user_id/);
  assert.match(ADMIN_SRC, /pu\.profile_image_url/);
});

test('a text-only report type is answered "no image", not an error and not a query', async () => {
  handlers = [
    [/FROM content_reports/, () => ({ rows: [reportRow('venue_review')], rowCount: 1 })],
  ];
  const res = await call('GET', '/api/admin/reports/7/image');
  assert.strictEqual(res.status, 404);
  assert.match(res.body.error, /no image/i);
  assert.strictEqual(ran(/FROM venue_reviews/).length, 0, 'venue reviews have no image column to read');
});

test('the image table and column come from the fixed map, never from the report row', async () => {
  for (const bogus of ['users; DROP TABLE users', 'venue_events', '', 'profile_image_url', 'constructor', '__proto__', 'toString']) {
    handlers = [[/FROM content_reports/, () => ({ rows: [reportRow(bogus)], rowCount: 1 })]];
    log = [];
    // eslint-disable-next-line no-await-in-loop
    const res = await call('GET', '/api/admin/reports/7/image');
    assert.strictEqual(res.status, 404, `content_type ${JSON.stringify(bogus)}`);
    assert.strictEqual(log.filter((q) => /^SELECT .* AS image_url/.test(q.sql)).length, 0);
  }
});

test('the takedown map is prototype-safe too, and refuses rather than 500s', async () => {
  // The twin of the check above, on the route that writes.
  for (const bogus of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    handlers = [[/SELECT \* FROM content_reports WHERE id/, () => ({ rows: [reportRow(bogus)], rowCount: 1 })]];
    log = [];
    // eslint-disable-next-line no-await-in-loop
    const res = await call('PUT', '/api/admin/reports/7', { action: 'hide' });
    assert.strictEqual(res.status, 400, `content_type ${bogus} -> ${res.text}`);
    assert.strictEqual(ran(/SET is_hidden/).length, 0, bogus);
    assert.strictEqual(ran(/INSERT INTO moderation_actions/).length, 0,
      `${bogus}: the audit log must not record work nobody did`);
  }
});

test('content that has since been deleted names the action still available', async () => {
  handlers = [
    [/FROM content_reports/, () => ({ rows: [reportRow('story')], rowCount: 1 })],
    [/FROM stories/, () => ({ rows: [], rowCount: 0 })],
  ];
  const res = await call('GET', '/api/admin/reports/7/image');
  assert.strictEqual(res.status, 404);
  assert.match(res.body.error, /Dismiss the report/);
  assert.ok(!res.body.error.includes('—'), 'house rule 1: no em dashes in user-visible copy');
});

test('an unknown, non-numeric or out-of-range report id is a 404, never a 500', async () => {
  handlers = [[/FROM content_reports/, () => ({ rows: [], rowCount: 0 })]];
  assert.strictEqual((await call('GET', '/api/admin/reports/8/image')).status, 404);

  // content_reports.id is SERIAL, so int4.
  for (const bad of ['abc', '99999999999', '0', '-1', '1.5', '2147483648']) {
    log = [];
    handlers = [];
    // eslint-disable-next-line no-await-in-loop
    const res = await call('GET', `/api/admin/reports/${bad}/image`);
    assert.strictEqual(res.status, 404, `id ${bad}`);
    assert.strictEqual(log.length, 0, `id ${bad} reached the database`);
    log = [];
    // eslint-disable-next-line no-await-in-loop
    const put = await call('PUT', `/api/admin/reports/${bad}`, { action: 'dismiss' });
    assert.strictEqual(put.status, 404, `PUT id ${bad}`);
    assert.strictEqual(log.length, 0, `PUT id ${bad} reached the database`);
  }
});

test('the image endpoint is admin-only, like every other route on this router', async () => {
  CURRENT_USER = { id: 5, name: 'Ava', role: 'user' };
  handlers = [];
  const res = await call('GET', '/api/admin/reports/7/image');
  assert.strictEqual(res.status, 403);
  assert.strictEqual(log.length, 0);
});


test('the helper reproduces routes/stories.js byte for byte, so adopting it is a no-op', () => {
  // The handoff this pins: stories.js is owned elsewhere and its one-line change is
  // `WHERE ${storyVisibilitySql({ viewer: '$1', authorAlias: 'u' })}`.
  const helper = sqlText(storyVisibilitySql({ viewer: '$1', authorAlias: 'u' }));

  if (STORIES_SRC.includes('storyVisibilitySql')) {
    // A mutation pass proved it, by dropping the reverse-direction term out of the block
    // clause in utils/relationships.js and watching all 4,676 tests stay green.
    assert.match(STORIES_SRC, /storyVisibilitySql\(\{[^}]*authorAlias: 'u'/,
      'the feed must keep its is_banned filter: a ban has to retract what the account already posted');
    assert.ok(!/excludeHidden:\s*false/.test(STORIES_SRC),
      'the feed must keep filtering takedowns');
    assert.match(helper, /s\.is_hidden IS NOT TRUE/, 'the emitted feed predicate must filter takedowns');
    assert.match(helper, /u\.is_banned IS NOT TRUE/, 'and stories by suspended accounts');
    assertMutualBlock(helper, '$1');
    return;
  }

  const feed = STORIES_SRC.slice(
    STORIES_SRC.indexOf('WHERE s.expires_at > NOW()') + 'WHERE '.length,
    STORIES_SRC.indexOf('ORDER BY s.created_at DESC')
  );
  assert.strictEqual(sqlText(feed), helper,
    'utils/relationships.js and routes/stories.js disagree. One of them is now wrong for the feed, ' +
    'and the report gate in routes/moderation.js follows whichever one the helper says.');
});

test('the report gate no longer carries its own copy of the predicate', () => {
  const gate = MODERATION_SRC.replace(/^\s*(\/\/|\*).*$/gm, '');
  assert.ok(!/FROM friendships WHERE \(requester_id/.test(gate),
    'the friendship grant is duplicated SQL again; it belongs in utils/relationships.js');
  assert.ok(!/JOIN flock_members fm2 ON fm2\.flock_id/.test(gate),
    'the flock-mate grant is duplicated SQL again');
  assert.match(MODERATION_SRC, /storyVisibilitySql\(/);
});

test('the report gate still runs the whole predicate, not a shortened one', async () => {
  handlers = [
    [/FROM stories s/, () => ({ rows: [{ sender_id: 9, is_hidden: false }], rowCount: 1 })],
    [/SELECT id, status, created_at FROM content_reports/, () => ({ rows: [] })],
    [/INSERT INTO content_reports/, () => ({ rows: [{ id: 1, status: 'open', created_at: 'now' }], rowCount: 1 })],
  ];
  const res = await call('POST', '/api/reports', {
    content_type: 'story', content_id: 55, reported_user_id: 9, reason: 'sexual',
  });
  assert.strictEqual(res.status, 201, res.text);
  const gate = ran(/FROM stories s/)[0].sql;
  // Without these a bare id lookup makes the report pipeline an oracle for
  // stories the reporter could never see.
  assert.match(gate, /FROM user_blocks b/);
  assert.match(gate, /FROM friendships/);
  assert.match(gate, /JOIN flock_members fm2/);
  assert.match(gate, /s\.expires_at > NOW\(\)/);
  // And the block clause names BOTH directions.
  assertMutualBlock(gate, '$2');
  assert.strictEqual(ran(/FROM stories s/)[0].params[1], 99, 'the viewer is the caller, bound not inlined');
});

test('the two deliberate differences from the feed are still there, and only those two', () => {
  const gate = sqlText(storyVisibilitySql({
    viewer: '$2', includeOwn: true, excludeHidden: false, excludeBannedAuthor: false,
  }));
  assert.ok(!/is_hidden/.test(gate));
  // A story whose author was banned an instant ago is still a real report about
  // content that was on real screens.
  assert.ok(!/is_banned/.test(gate));
  // Everything else is shared.
  assert.match(gate, /FROM user_blocks b/);
  assert.match(gate, /FROM friendships/);
  assert.match(gate, /JOIN flock_members fm2/);
  assertMutualBlock(gate, '$2');
});

test('you can report your own story instead of being told it does not exist', () => {
  assert.match(sqlText(storyVisibilitySql({ viewer: '$2' })), /s\.user_id = \$2 OR/);
  assert.ok(!/s\.user_id = \$2 OR/.test(sqlText(storyVisibilitySql({ viewer: '$2', includeOwn: false }))));
});

test('the ban filter works without a users join, for callers that have none', () => {
  const joined = storyVisibilitySql({ viewer: '$1', authorAlias: 'u' });
  const standalone = storyVisibilitySql({ viewer: '$1' });
  assert.match(joined, /u\.is_banned IS NOT TRUE/);
  assert.match(standalone, /NOT EXISTS \(SELECT 1 FROM users ban_u/,
    'a caller that never joined users would otherwise get SQL naming an alias it did not declare');
});

test('the builder refuses anything that is not an identifier or a placeholder', () => {
  // Nothing here comes from a request today.
  for (const evil of ["s; DROP TABLE users --", 's.user_id', '', 1, null, {}]) {
    assert.throws(() => storyVisibilitySql({ story: evil }), /bare SQL identifier/, String(evil));
  }
  // null is the one legal non-identifier for authorAlias: it means "this caller
  // has not joined users, build the EXISTS form instead".
  for (const evil of ["u; DROP TABLE users --", 'u.is_banned', '', 1, {}]) {
    assert.throws(() => storyVisibilitySql({ authorAlias: evil }), /bare SQL identifier/, String(evil));
  }
  assert.doesNotThrow(() => storyVisibilitySql({ authorAlias: null }));
  for (const evil of ['1', '$1 OR 1=1', 'x', 1, '$0']) {
    assert.throws(() => storyVisibilitySql({ viewer: evil }), /bind placeholder/, String(evil));
  }
});


test('a report naming neither content nor a user is refused, and files nothing', async () => {
  // Explicit nulls count as absent, exactly as __tests__/arrayShapeSweep.test.js requires
  // everywhere else.
  handlers = [
    [/SELECT id, status, created_at FROM content_reports/, () => ({ rows: [] })],
    [/INSERT INTO content_reports/, () => ({ rows: [{ id: 1, status: 'open', created_at: 'now' }], rowCount: 1 })],
  ];
  for (const body of [
    { content_type: 'profile', reason: 'spam' },
    { content_type: 'profile', reason: 'spam', content_id: null, reported_user_id: null, details: null },
  ]) {
    const res = await call('POST', '/api/reports', body);
    assert.strictEqual(res.status, 400, JSON.stringify(body));
    assert.match(res.body.error, /name the message or the person/);
  }
  assert.strictEqual(ran(/INSERT INTO content_reports/).length, 0, 'nothing may be filed');
});

test('a report naming nothing is refused before the hourly budget is spent', async () => {
  // Same order as the self-report refusal: nothing is stored, so none of the ten reports
  // an hour may go on it.
  handlers = [];
  for (let i = 0; i < 11; i++) {
    // eslint-disable-next-line no-await-in-loop
    const res = await call('POST', '/api/reports', { content_type: 'profile', reason: 'spam' });
    assert.strictEqual(res.status, 400, `attempt ${i + 1}: ${JSON.stringify(res.body)}`);
  }
});

test('a report naming only a user, or only content, is still accepted', async () => {
  handlers = [
    [/SELECT id FROM users WHERE id = \$1/, () => ({ rows: [{ id: 42 }], rowCount: 1 })],
    [/SELECT id, status, created_at FROM content_reports/, () => ({ rows: [] })],
    [/INSERT INTO content_reports/, () => ({ rows: [{ id: 1, status: 'open', created_at: 'now' }], rowCount: 1 })],
  ];
  const onlyUser = await call('POST', '/api/reports', {
    content_type: 'profile', reported_user_id: 42, reason: 'harassment',
  });
  assert.strictEqual(onlyUser.status, 201, onlyUser.text);

  handlers = [
    [/FROM guest_rsvps gr/, () => ({ rows: [{ sender_id: null, is_hidden: false }], rowCount: 1 })],
    [/SELECT id, status, created_at FROM content_reports/, () => ({ rows: [] })],
    [/INSERT INTO content_reports/, () => ({ rows: [{ id: 2, status: 'open', created_at: 'now' }], rowCount: 1 })],
  ];
  log = [];
  const onlyContent = await call('POST', '/api/reports', {
    content_type: 'guest_rsvp', content_id: 55, reason: 'hate',
  });
  assert.strictEqual(onlyContent.status, 201, onlyContent.text);
  assert.strictEqual(ran(/INSERT INTO content_reports/).length, 1,
    'a guest RSVP has no account behind it; the guard must not have made this unreportable');
});

test('a report that names nobody is deduped on the author it resolved to', async () => {
  handlers = [
    [/FROM venue_promotions/, () => ({ rows: [{ sender_id: 12, is_hidden: false }], rowCount: 1 })],
    [/SELECT id, status, created_at FROM content_reports/, () => ({ rows: [] })],
    [/INSERT INTO content_reports/, () => ({ rows: [{ id: 1, status: 'open', created_at: 'now' }], rowCount: 1 })],
  ];
  const res = await call('POST', '/api/reports', { content_type: 'venue_promotion', content_id: 55, reason: 'spam' });
  assert.strictEqual(res.status, 201, res.text);
  const dupe = ran(/SELECT id, status, created_at FROM content_reports/)[0];
  const insert = ran(/INSERT INTO content_reports/)[0];
  assert.strictEqual(dupe.params[3], 12, 'the dedupe looked for a different reported user than the insert stores');
  assert.strictEqual(insert.params[1], 12);
});
