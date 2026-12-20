// Run: node --test (from backend/)
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const express = require('express');

process.env.JWT_SECRET = 'messages-reliability-test-secret';

const pool = require('../config/database');

// ── Fixture dispatcher (same shape as queryReliability.test.js) ──────────────
let handlers = [];
let log = [];

async function dispatch(sql, params) {
  const flat = String(sql).replace(/\s+/g, ' ').trim();
  log.push({ sql: flat, params });
  for (const [re, fn] of handlers) {
    if (re.test(flat)) {
      const out = await fn(params || [], flat);
      return out === undefined ? { rows: [], rowCount: 0 } : out;
    }
  }
  // The strict throw below is the whole point of this dispatcher, so a read that wants an
  // invisible set says so in its own script.
  throw new Error(`unscripted query: ${flat.slice(0, 160)}`);
}

pool.query = (sql, params) => dispatch(sql, params);
pool.connect = async () => ({
  query: (sql, params) => {
    if (/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(sql)) return Promise.resolve({ rows: [], rowCount: 0 });
    return dispatch(sql, params);
  },
  release: () => {},
});

function on(re, fn) { handlers.push([re, fn]); }

// ── Module stubs, installed BEFORE the router is required ────────────────────
const authMod = require('../middleware/auth');
let CURRENT_USER = { id: 1, name: 'Ava', email_verified: true, role: 'user' };
authMod.authenticate = (req, _res, next) => { req.user = CURRENT_USER; next(); };

const pushMod = require('../services/pushHelper');
pushMod.pushIfOffline = async () => ({ skipped: true, reason: 'test' });
pushMod.pushIfOfflineDebounced = async () => ({ skipped: true, reason: 'test' });

const moderationMod = require('../utils/moderation');
moderationMod.moderateImage = async () => ({ allowed: true });

const messagesRouter = require('../routes/messages');

const app = express();
app.use(express.json({ limit: '8mb' }));
app.set('io', null);
app.use('/api', messagesRouter);

let base;
const server = http.createServer(app);
test.before(() => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; resolve(); });
}));
test.after(() => new Promise((resolve) => {
  server.close(() => resolve());
  pool.end?.().catch(() => {});
}));

test.beforeEach(() => {
  handlers = [];
  log = [];
  CURRENT_USER = { id: 1, name: 'Ava', email_verified: true, role: 'user' };
});

async function call(method, p, body) {
  const res = await fetch(base + p, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, body: json, text };
}


// A query that needs a particular tie order has to ask for it.
function hostileTimeSortDesc(rows, tiebreakIdDesc) {
  return [...rows].sort((a, b) => {
    const t = new Date(b.created_at) - new Date(a.created_at);
    if (t !== 0) return t;
    return tiebreakIdDesc ? b.id - a.id : a.id - b.id;
  });
}

function scriptFlockHistory(corpus, { invisibleIds = [] } = {}) {
  on(/SELECT id FROM flock_members WHERE flock_id = \$1 AND user_id = \$2 AND status = 'accepted'/,
    () => ({ rows: [{ id: 99 }], rowCount: 1 }));
  on(/blocked_id AS id FROM user_blocks/,
    () => ({ rows: invisibleIds.map((id) => ({ id })), rowCount: invisibleIds.length }));

  on(/FROM messages m LEFT JOIN users u/, (p, sql) => {
    let flockId, before, limit, invisible;
    if (sql.includes('($2::int IS NULL OR m.id < $2)') || sql.includes('m.id < $2')) {
      [flockId, before, limit, invisible] = p;
    } else {
      [flockId, limit, invisible] = p; before = null;
    }
    const inv = (invisible || []).map(Number);
    const nullGuard = sql.includes('m.sender_id IS NULL OR');
    const filtersHidden = sql.includes('is_hidden IS NOT TRUE');
    const filtersBlocks = sql.includes('= ANY(');

    let rows = corpus.filter((m) => {
      if (m.flock_id !== Number(flockId)) return false;
      if (before != null && !(m.id < Number(before))) return false;
      if (filtersHidden && m.is_hidden) return false;
      if (filtersBlocks) {
        if (m.sender_id == null) {
          // Postgres three-valued logic: NOT (NULL = ANY(nonempty)) is NULL,
          // and WHERE drops NULL. Empty array compares FALSE; NOT FALSE keeps.
          if (!nullGuard && inv.length > 0) return false;
        } else if (inv.includes(m.sender_id)) {
          return false;
        }
      }
      return true;
    });

    rows = /ORDER BY m\.id DESC/.test(sql)
      ? [...rows].sort((a, b) => b.id - a.id)
      : hostileTimeSortDesc(rows, /created_at DESC, m\.id DESC/.test(sql));
    rows = rows.slice(0, Number(limit));
    return {
      rows: rows.map((m) => ({
        ...m,
        sender_name: m.sender_id == null ? null : `User${m.sender_id}`,
        sender_image: null,
      })),
      rowCount: rows.length,
    };
  });

  on(/FROM emoji_reactions er JOIN users u/, (p) => {
    const wanted = new Set((p[0] || []).map(Number));
    const rows = corpus
      .flatMap((m) => (m.reactionRows || []).map((r) => ({ message_id: m.id, ...r })))
      .filter((r) => wanted.has(r.message_id))
      .map((r) => ({ ...r, user_name: `User${r.user_id}` }));
    return { rows, rowCount: rows.length };
  });

  // __tests__/chatReadReceipts.test.js owns the behaviour; these exist so the strict
  // dispatcher models what the route runs.
  on(/FROM flock_members fm JOIN users u/, () => ({ rows: [], rowCount: 0 }));
  on(/UPDATE flock_members SET last_delivered_message_id/, () => ({ rows: [], rowCount: 0 }));
}

// GET /api/dm/:userId — same treatment for the DM thread.
function scriptDmThread(corpus, { blockedPair = false, bannedCounterpart = false } = {}) {
  on(/SELECT 1 FROM user_blocks/, () => (blockedPair ? { rows: [{ '?column?': 1 }], rowCount: 1 } : { rows: [], rowCount: 0 }));

  // The thread read's second gate.
  on(/^SELECT 1 FROM users WHERE id = \$1 AND is_banned IS TRUE$/,
    () => (bannedCounterpart ? { rows: [{ '?column?': 1 }], rowCount: 1 } : { rows: [], rowCount: 0 }));

  // Reply-preview hydration FIRST: it also matches "FROM direct_messages dm
  // JOIN users u", so it must be distinguished by its ANY($1) shape.
  on(/dm\.id = ANY\(\$1\)/, (p, sql) => {
    const wanted = new Set((p[0] || []).map(Number));
    const [, me, other] = [null, Number(p[1]), Number(p[2])];
    const filtersHidden = /COALESCE\(dm\.is_hidden, false\) = false/.test(sql) || /COALESCE\(is_hidden, false\) = false/.test(sql);
    const rows = corpus
      .filter((m) => wanted.has(m.id))
      .filter((m) => !(filtersHidden && m.is_hidden))
      .filter((m) => (m.sender_id === me && m.receiver_id === other) || (m.sender_id === other && m.receiver_id === me))
      // The quoted author's id only when the statement selects it, so a test
      // reading it off the answer reads the route's column list, not this one.
      .map((m) => ({
        id: m.id,
        message_text: m.message_text,
        ...(/^SELECT dm\.id, dm\.message_text, dm\.sender_id, /.test(sql) ? { sender_id: m.sender_id } : {}),
        sender_name: `User${m.sender_id}`,
      }));
    return { rows, rowCount: rows.length };
  });

  // The thread read: its page comes from one index-ordered half per direction, then joins
  // to users.
  on(/\) dm JOIN users u ON u\.id = dm\.sender_id/, (p, sql) => {
    const me = Number(p[0]);
    const other = Number(p[1]);
    let before = null;
    let limit;
    if (sql.includes('($3::int IS NULL OR dm.id < $3)') || sql.includes('dm.id < $3') || sql.includes('OR id < $3)')) {
      before = p[2]; limit = p[3];
    } else {
      limit = p[2];
    }
    const filtersHidden = /COALESCE\((?:dm\.)?is_hidden, false\) = false/.test(sql);

    let rows = corpus.filter((m) => {
      const inPair = (m.sender_id === me && m.receiver_id === other) || (m.sender_id === other && m.receiver_id === me);
      if (!inPair) return false;
      if (filtersHidden && m.is_hidden) return false;
      if (before != null && !(m.id < Number(before))) return false;
      return true;
    });
    rows = /ORDER BY dm\.id DESC/.test(sql)
      ? [...rows].sort((a, b) => b.id - a.id)
      : hostileTimeSortDesc(rows, /created_at DESC, dm\.id DESC/.test(sql));
    rows = rows.slice(0, Number(limit));
    return {
      rows: rows.map((m) => ({ ...m, sender_name: `User${m.sender_id}`, sender_image: null })),
      rowCount: rows.length,
    };
  });

  on(/FROM dm_emoji_reactions dr JOIN users u/, (p) => {
    const wanted = new Set((p[0] || []).map(Number));
    const rows = corpus
      .flatMap((m) => (m.reactionRows || []).map((r) => ({ dm_id: m.id, ...r })))
      .filter((r) => wanted.has(r.dm_id))
      .map((r) => ({ ...r, user_name: `User${r.user_id}` }));
    return { rows, rowCount: rows.length };
  });

  // Read receipts (migration 065): one constant statement that stamps delivered_at on
  // everything from the other person that has not been receipted yet.
  on(/UPDATE direct_messages SET delivered_at/, () => ({ rows: [], rowCount: 0 }));

  on(/UPDATE direct_messages SET read_status = TRUE WHERE sender_id = \$1 AND receiver_id = \$2/, (p, sql) => {
    const filtersHidden = /COALESCE\(is_hidden, false\) = false/.test(sql);
    let n = 0;
    for (const m of corpus) {
      if (m.sender_id !== Number(p[0]) || m.receiver_id !== Number(p[1]) || m.read_status) continue;
      if (filtersHidden && m.is_hidden) continue;
      m.read_status = true;
      n += 1;
    }
    return { rows: [], rowCount: n };
  });
}

// GET /api/dm — the conversation list, with the same hostile tie modelling on
// the DISTINCT ON pick.
function scriptDmList(corpus, { invisibleIds = [] } = {}) {
  on(/blocked_id AS id FROM user_blocks/,
    () => ({ rows: invisibleIds.map((id) => ({ id })), rowCount: invisibleIds.length }));

  on(/DISTINCT ON \(other_id\)/, (p, sql) => {
    const [me, invisible, limit] = p;
    const hiddenPartners = new Set(sql.includes('NOT (other_id = ANY($2::int[]))') ? (invisible || []) : []);
    const innerTiebreak = /ORDER BY other_id, created_at DESC, id DESC/.test(sql);
    const outerTiebreak = /ORDER BY l\.created_at DESC, l\.id DESC/.test(sql);
    const limits = /LIMIT \$3\s*$/.test(sql.trim());

    const latest = new Map();
    for (const m of corpus) {
      if (m.sender_id !== me && m.receiver_id !== me) continue;
      if (m.is_hidden) continue;
      const other = m.sender_id === me ? m.receiver_id : m.sender_id;
      if (hiddenPartners.has(other)) continue;
      const held = latest.get(other);
      if (!held) { latest.set(other, m); continue; }
      const dt = new Date(m.created_at) - new Date(held.created_at);
      // Distinct on keeps the FIRST row of its sort.
      if (dt > 0 || (dt === 0 && innerTiebreak && m.id > held.id)) latest.set(other, m);
    }
    let rows = [...latest.values()].sort((a, b) => {
      const t = new Date(b.created_at) - new Date(a.created_at);
      if (t !== 0) return t;
      return outerTiebreak ? b.id - a.id : a.id - b.id;
    });
    if (limits) rows = rows.slice(0, limit);
    rows = rows.map((m) => {
      const other = m.sender_id === me ? m.receiver_id : m.sender_id;
      return {
        id: m.id, message_text: m.message_text, created_at: m.created_at,
        read_status: m.read_status, sender_id: m.sender_id,
        other_id: other, other_name: `User${other}`, other_image: null,
      };
    });
    return { rows, rowCount: rows.length };
  });

  on(/unread_count/, (p, sql) => {
    const scopes = sql.includes('sender_id = ANY($2::int[])');
    const filtersHidden = /COALESCE\(is_hidden, false\) = false/.test(sql);
    const scoped = new Set(p[1] || []);
    const counts = new Map();
    for (const m of corpus) {
      if (m.receiver_id !== p[0] || m.read_status) continue;
      if (filtersHidden && m.is_hidden) continue;
      if (scopes && !scoped.has(m.sender_id)) continue;
      counts.set(m.sender_id, (counts.get(m.sender_id) || 0) + 1);
    }
    return { rows: [...counts].map(([sender_id, unread_count]) => ({ sender_id, unread_count })) };
  });
}

const ids = (res) => res.body.messages.map((m) => m.id);


function pagedCorpus() {
  return [
    { id: 1, flock_id: 7, sender_id: 2, message_text: 'm1', message_type: 'text', is_hidden: false, created_at: '2026-08-14T10:00:00.000Z' },
    { id: 2, flock_id: 7, sender_id: 3, message_text: 'm2', message_type: 'text', is_hidden: false, created_at: '2026-08-14T10:00:05.000Z' },
    { id: 3, flock_id: 7, sender_id: 2, message_text: 'm3', message_type: 'text', is_hidden: false, created_at: '2026-08-14T10:00:10.000Z' },
    { id: 4, flock_id: 7, sender_id: 3, message_text: 'm4', message_type: 'text', is_hidden: false, created_at: '2026-08-14T10:00:10.000Z' },
    { id: 5, flock_id: 7, sender_id: 2, message_text: 'm5', message_type: 'text', is_hidden: false, created_at: '2026-08-14T10:00:08.000Z' },
    { id: 6, flock_id: 7, sender_id: 3, message_text: 'm6', message_type: 'text', is_hidden: false, created_at: '2026-08-14T10:00:20.000Z' },
  ];
}

test('flock history: pages tile exactly across timestamp ties and id/timestamp inversions', async () => {
  const corpus = pagedCorpus();
  scriptFlockHistory(corpus);

  const page1 = await call('GET', '/api/flocks/7/messages?limit=3');
  assert.strictEqual(page1.status, 200, page1.text);
  assert.strictEqual(page1.body.messages.length, 3);

  // The paging client's cursor: the id of the OLDEST message it received —
  // messages arrive chronological, so that is the first element.
  const cursor = page1.body.messages[0].id;
  const page2 = await call('GET', `/api/flocks/7/messages?limit=3&before=${cursor}`);
  assert.strictEqual(page2.status, 200, page2.text);

  const seen = [...ids(page1), ...ids(page2)].sort((a, b) => a - b);
  assert.deepStrictEqual(seen, [1, 2, 3, 4, 5, 6],
    'every visible message exactly once across the two pages — a duplicate is the tie ' +
    'splitting differently per page, a gap is the cursor filtering on a key the sort ignored');
});

test('flock history: a message arriving between page fetches shifts nothing already paged', async () => {
  const corpus = pagedCorpus();
  scriptFlockHistory(corpus);

  const page1 = await call('GET', '/api/flocks/7/messages?limit=3');
  const cursor = page1.body.messages[0].id;

  // Two sends land while the user scrolls: one normal, one whose timestamp
  // LAGS the whole first page (its transaction started before the fetch).
  corpus.push(
    { id: 7, flock_id: 7, sender_id: 2, message_text: 'live', message_type: 'text', is_hidden: false, created_at: '2026-08-14T10:00:30.000Z' },
    { id: 8, flock_id: 7, sender_id: 3, message_text: 'laggard', message_type: 'text', is_hidden: false, created_at: '2026-08-14T10:00:02.000Z' },
  );

  const page2 = await call('GET', `/api/flocks/7/messages?limit=3&before=${cursor}`);
  const seen = [...ids(page1), ...ids(page2)].sort((a, b) => a - b);
  assert.deepStrictEqual(seen, [1, 2, 3, 4, 5, 6],
    'the cursor page must contain exactly the pre-fetch backlog: new arrivals carry higher ' +
    'ids and belong to a FRESH first page, never spliced into a page already cut');
});

test('flock history: each page arrives chronological and carries a reactions array per message', async () => {
  const corpus = pagedCorpus();
  corpus[5].reactionRows = [{ emoji: '🔥', user_id: 2 }];
  scriptFlockHistory(corpus);

  const res = await call('GET', '/api/flocks/7/messages?limit=50');
  assert.strictEqual(res.status, 200, res.text);
  const order = ids(res);
  assert.deepStrictEqual(order, [...order].sort((a, b) => a - b), 'chronological, oldest first');
  assert.ok(res.body.messages.every((m) => Array.isArray(m.reactions)), 'response shape: reactions on every message');
  assert.deepStrictEqual(res.body.messages.find((m) => m.id === 6).reactions.map((r) => r.emoji), ['🔥']);
});


test('a deleted account\'s messages survive for viewers who hold a block anywhere', async () => {
  const corpus = pagedCorpus();
  corpus.push({ id: 9, flock_id: 7, sender_id: null, message_text: 'from a deleted account', message_type: 'text', is_hidden: false, created_at: '2026-08-14T10:00:40.000Z' });

  // Viewer 1 has blocked user 3 — somewhere, anywhere.
  scriptFlockHistory(corpus, { invisibleIds: [3] });

  const res = await call('GET', '/api/flocks/7/messages?limit=50');
  assert.strictEqual(res.status, 200, res.text);
  const got = ids(res);
  assert.ok(got.includes(9), 'the deleted account\'s message must not vanish behind the block filter');
  assert.ok(!got.some((id) => [2, 4, 6].includes(id)), 'while the blocked user\'s messages stay gone');
  assert.strictEqual(res.body.messages.find((m) => m.id === 9).sender_name, null,
    'and it renders as an anonymous row, not an error');
});

test('with no blocks at all, the deleted account\'s messages were already visible — pinned so the fix cannot regress the easy case', async () => {
  const corpus = pagedCorpus();
  corpus.push({ id: 9, flock_id: 7, sender_id: null, message_text: 'from a deleted account', message_type: 'text', is_hidden: false, created_at: '2026-08-14T10:00:40.000Z' });
  scriptFlockHistory(corpus, { invisibleIds: [] });

  const res = await call('GET', '/api/flocks/7/messages?limit=50');
  assert.ok(ids(res).includes(9));
});


test('a taken-down flock message with reactions: absent from the page, and its id never reaches the reactions query', async () => {
  const corpus = pagedCorpus();
  corpus[2].is_hidden = true; // id 3
  corpus[2].reactionRows = [{ emoji: '👍', user_id: 2 }, { emoji: '🔥', user_id: 3 }];
  scriptFlockHistory(corpus);

  const res = await call('GET', '/api/flocks/7/messages?limit=50');
  assert.strictEqual(res.status, 200, res.text);
  assert.ok(!ids(res).includes(3), 'hidden message resurfaced through the history read');

  const reactionsQ = log.find((q) => /FROM emoji_reactions/.test(q.sql));
  assert.ok(reactionsQ, 'reactions were fetched for the visible rows');
  assert.ok(!(reactionsQ.params[0] || []).map(Number).includes(3),
    'the hidden message\'s id was handed to the reactions query — its reaction rows ' +
    '(sitting orphaned until an unhide or a delete cascade) must never be read back out');
});

test('a blocked user\'s reaction on a visible third-party message is filtered from the reactions list', async () => {
  const corpus = pagedCorpus();
  // id 5 is from user 2 — a third party neither side of the block.
  corpus[4].reactionRows = [{ emoji: '🔥', user_id: 3 }, { emoji: '👍', user_id: 4 }];
  scriptFlockHistory(corpus, { invisibleIds: [3] });

  const res = await call('GET', '/api/flocks/7/messages?limit=50');
  const msg5 = res.body.messages.find((m) => m.id === 5);
  assert.ok(msg5, 'the third party\'s message itself is visible');
  assert.deepStrictEqual(msg5.reactions.map((r) => r.user_id), [4],
    'the blocked user\'s name and activity leaked through the reactions list');
});


function dmThreadCorpus() {
  // Conversation between 1 and 2, staged like the flock corpus: ids 13/14 tie
  // on created_at, id 15's timestamp lags them.
  return [
    { id: 11, sender_id: 2, receiver_id: 1, message_text: 'd1', message_type: 'text', is_hidden: false, read_status: true, reply_to_id: null, created_at: '2026-08-14T11:00:00.000Z' },
    { id: 12, sender_id: 1, receiver_id: 2, message_text: 'd2', message_type: 'text', is_hidden: false, read_status: true, reply_to_id: null, created_at: '2026-08-14T11:00:05.000Z' },
    { id: 13, sender_id: 2, receiver_id: 1, message_text: 'd3', message_type: 'text', is_hidden: false, read_status: false, reply_to_id: null, created_at: '2026-08-14T11:00:10.000Z' },
    { id: 14, sender_id: 1, receiver_id: 2, message_text: 'd4', message_type: 'text', is_hidden: false, read_status: true, reply_to_id: null, created_at: '2026-08-14T11:00:10.000Z' },
    { id: 15, sender_id: 2, receiver_id: 1, message_text: 'd5', message_type: 'text', is_hidden: false, read_status: false, reply_to_id: null, created_at: '2026-08-14T11:00:08.000Z' },
    { id: 16, sender_id: 1, receiver_id: 2, message_text: 'd6', message_type: 'text', is_hidden: false, read_status: true, reply_to_id: null, created_at: '2026-08-14T11:00:20.000Z' },
  ];
}

test('DM thread: pages tile exactly, including across an id/timestamp inversion', async () => {
  const corpus = dmThreadCorpus();
  scriptDmThread(corpus);

  const page1 = await call('GET', '/api/dm/2?limit=3');
  assert.strictEqual(page1.status, 200, page1.text);
  const cursor = page1.body.messages[0].id;

  // A DM lands mid-scroll; it must not disturb the cursor page.
  corpus.push({ id: 17, sender_id: 2, receiver_id: 1, message_text: 'live', message_type: 'text', is_hidden: false, read_status: false, reply_to_id: null, created_at: '2026-08-14T11:00:30.000Z' });

  const page2 = await call('GET', `/api/dm/2?limit=3&before=${cursor}`);
  const seen = [...ids(page1), ...ids(page2)].sort((a, b) => a - b);
  assert.deepStrictEqual(seen, [11, 12, 13, 14, 15, 16]);
});

test('DM thread: a hidden message is gone, and a reply POINTING at it carries no preview of the taken-down text', async () => {
  const corpus = dmThreadCorpus();
  corpus[0].is_hidden = true; // id 11 taken down
  corpus[0].reactionRows = [{ emoji: '💀', user_id: 2 }];
  corpus[4].reply_to_id = 11; // id 15 quotes the taken-down message
  corpus[5].reply_to_id = 12; // id 16 quotes a visible one
  scriptDmThread(corpus);

  const res = await call('GET', '/api/dm/2?limit=50');
  assert.strictEqual(res.status, 200, res.text);
  assert.ok(!ids(res).includes(11), 'hidden DM resurfaced in the thread');

  const quoting = res.body.messages.find((m) => m.id === 15);
  assert.strictEqual(quoting.reply_to, undefined,
    'the takedown leaked back out through the reply preview');
  const okQuote = res.body.messages.find((m) => m.id === 16);
  assert.strictEqual(okQuote.reply_to.message_text, 'd2', 'visible reply targets still hydrate');
  // With the quoted author's id, as the flock quote and both DM send paths carry it: a
  // client that learns of a block takes that person's words out of a quote by it.
  assert.strictEqual(okQuote.reply_to.sender_id, 1, "the quote names whose words it carries");

  const reactionsQ = log.find((q) => /FROM dm_emoji_reactions/.test(q.sql));
  assert.ok(!(reactionsQ.params[0] || []).map(Number).includes(11),
    'the hidden DM\'s reaction rows must never be read back out');
});

test('DM thread: a banned counterpart hands back an empty thread, and the history query never runs', async () => {
  // The gate the thread read applies after the pair block check.
  scriptDmThread(dmThreadCorpus(), { bannedCounterpart: true });

  const res = await call('GET', '/api/dm/2?limit=50');
  assert.strictEqual(res.status, 200, res.text);
  assert.deepStrictEqual(res.body.messages, []);
  assert.strictEqual(res.body.blocked, true);
  assert.ok(!log.some((q) => /\) dm JOIN users u ON u\.id = dm\.sender_id/.test(q.sql)),
    'the thread was read anyway and only filtered afterwards');
});


test('a hidden unread DM is not counted, and opening the thread sweeps it read so an unhide cannot resurrect a stale badge', async () => {
  const corpus = [
    { id: 21, sender_id: 2, receiver_id: 1, message_text: 'taken down', message_type: 'text', is_hidden: true, read_status: false, reply_to_id: null, created_at: '2026-08-14T12:00:00.000Z' },
    { id: 22, sender_id: 2, receiver_id: 1, message_text: 'hello', message_type: 'text', is_hidden: false, read_status: true, reply_to_id: null, created_at: '2026-08-14T12:00:05.000Z' },
  ];
  scriptDmList(corpus);
  scriptDmThread(corpus);

  const list = await call('GET', '/api/dm');
  assert.strictEqual(list.status, 200, list.text);
  assert.strictEqual(list.body.conversations.length, 1);
  assert.strictEqual(list.body.conversations[0].unread, 0,
    'a hidden message held the unread badge above zero — a badge the user can never clear, ' +
    'because no read surface will ever show them the message behind it');
  assert.strictEqual(list.body.conversations[0].lastMessage, 'hello',
    'and the preview must be the visible message, not the taken-down one');

  // Opening the thread marks the partner's unread messages read — INCLUDING hidden ones.
  const thread = await call('GET', '/api/dm/2?limit=50');
  assert.strictEqual(thread.status, 200, thread.text);
  assert.strictEqual(corpus[0].read_status, true,
    'the read sweep skipped the hidden row, so an unhide would bring it back as phantom unread');

  corpus[0].is_hidden = false; // moderator reverses the takedown
  log = [];
  const after = await call('GET', '/api/dm');
  assert.strictEqual(after.body.conversations[0].unread, 0);
});

// A statement that marks one row marks one row here too.
function scriptDmReadMark(corpus) {
  on(/^UPDATE direct_messages SET read_status = TRUE WHERE (id = \$1 AND receiver_id = \$2|receiver_id = \$2 AND)/, (p, sql) => {
    const id = Number(p[0]);
    const me = Number(p[1]);
    const guardsNamed = /COALESCE\(is_hidden, false\) = false AND sender_deleted_at IS NULL/.test(sql);
    const named = corpus.find((m) => m.id === id && m.receiver_id === me
      && !(guardsNamed && (m.is_hidden || m.sender_deleted_at)));
    if (!named) return { rows: [], rowCount: 0 };
    const hit = [named];
    const sweeps = /id < \$1 AND read_status = FALSE AND sender_id = \( SELECT t\.sender_id FROM direct_messages t WHERE t\.id = \$1 AND t\.receiver_id = \$2 AND COALESCE\(t\.is_hidden, false\) = false AND t\.sender_deleted_at IS NULL \)/.test(sql);
    if (sweeps) {
      for (const m of corpus) {
        if (m.id < id && m.receiver_id === me && !m.read_status && m.sender_id === named.sender_id) hit.push(m);
      }
    }
    for (const m of hit) m.read_status = true;
    return { rows: hit.map((m) => ({ id: m.id, read_status: true })), rowCount: hit.length };
  });
}

test('a live mark covers the whole burst from that person, and nothing else', async () => {
  const dm = (id, sender, receiver, extra = {}) => ({
    id, sender_id: sender, receiver_id: receiver, message_text: `m${id}`, message_type: 'text',
    is_hidden: false, read_status: false, reply_to_id: null, created_at: '2026-08-14T14:00:00.000Z', ...extra,
  });
  const corpus = [
    dm(40, 3, 1),                        // somebody else's thread
    dm(41, 2, 1, { is_hidden: true }),   // taken down, swept the way opening the thread sweeps it
    dm(42, 2, 1),                        // "omg"
    dm(43, 1, 2),                        // my own, unread by THEM
    dm(44, 2, 1),                        // "look at this": the id the timer carries
    dm(45, 2, 1),                        // arrived after the mark went out
  ];
  scriptDmReadMark(corpus);

  const res = await call('PUT', '/api/dm/44/read');
  assert.strictEqual(res.status, 200, res.text);
  assert.deepStrictEqual(res.body.message, { id: 44, read_status: true },
    'the answer is the named row\'s ack and nothing of the rows swept with it');

  const unread = corpus.filter((m) => !m.read_status).map((m) => m.id);
  assert.deepStrictEqual(unread, [40, 43, 45],
    'the first of the burst stayed unread, or the mark reached another thread, '
      + 'somebody else\'s copy, or a message that had not arrived');
});

test('a mark on a row that is not yours sweeps nothing and learns only 404', async () => {
  const corpus = [
    { id: 50, sender_id: 2, receiver_id: 1, message_text: 'mine to read', message_type: 'text', is_hidden: false, read_status: false, reply_to_id: null, created_at: '2026-08-14T14:00:00.000Z' },
    { id: 51, sender_id: 1, receiver_id: 2, message_text: 'theirs to read', message_type: 'text', is_hidden: false, read_status: false, reply_to_id: null, created_at: '2026-08-14T14:00:01.000Z' },
  ];
  scriptDmReadMark(corpus);
  const res = await call('PUT', '/api/dm/51/read');
  assert.strictEqual(res.status, 404, res.text);
  assert.deepStrictEqual(corpus.map((m) => m.read_status), [false, false]);
});


test('when a partner\'s last two messages tie on created_at, the preview is the LATER one', async () => {
  const corpus = [
    { id: 31, sender_id: 3, receiver_id: 1, message_text: 'first of the burst', message_type: 'text', is_hidden: false, read_status: true, reply_to_id: null, created_at: '2026-08-14T13:00:00.000Z' },
    { id: 32, sender_id: 3, receiver_id: 1, message_text: 'actually, this instead', message_type: 'text', is_hidden: false, read_status: true, reply_to_id: null, created_at: '2026-08-14T13:00:00.000Z' },
  ];
  scriptDmList(corpus);

  const res = await call('GET', '/api/dm');
  assert.strictEqual(res.status, 200, res.text);
  assert.strictEqual(res.body.conversations[0].lastMessage, 'actually, this instead',
    'DISTINCT ON with no id tiebreak picks an arbitrary row of the tie — the inbox preview ' +
    'showed a message the sender had already followed up on');
});


test('flock history: query count for a 50-message page equals the count for 1 message', async () => {
  const one = [{ id: 1, flock_id: 7, sender_id: 2, message_text: 'm', message_type: 'text', is_hidden: false, created_at: '2026-08-14T10:00:00.000Z', reactionRows: [{ emoji: '🔥', user_id: 2 }] }];
  scriptFlockHistory(one);
  const resOne = await call('GET', '/api/flocks/7/messages?limit=50');
  assert.strictEqual(resOne.status, 200, resOne.text);
  const countForOne = log.length;

  handlers = []; log = [];
  const many = Array.from({ length: 50 }, (_, i) => ({
    id: i + 1, flock_id: 7, sender_id: 2 + (i % 3), message_text: `m${i}`, message_type: 'text',
    is_hidden: false, created_at: new Date(Date.UTC(2026, 7, 14, 10, 0, i)).toISOString(),
    reactionRows: [{ emoji: '🔥', user_id: 2 }],
  }));
  scriptFlockHistory(many);
  const resMany = await call('GET', '/api/flocks/7/messages?limit=50');
  assert.strictEqual(resMany.status, 200, resMany.text);
  assert.strictEqual(resMany.body.messages.length, 50);

  assert.strictEqual(log.length, countForOne,
    'a per-message lookup crept back in — reactions and sender profiles are batched');
  assert.ok(countForOne <= 7, `constant part grew: ${countForOne} queries for one message`);
});

test('DM thread: query count for 50 messages with reactions and replies equals the count for 1', async () => {
  const mk = (n) => Array.from({ length: n }, (_, i) => ({
    id: i + 1, sender_id: i % 2 === 0 ? 2 : 1, receiver_id: i % 2 === 0 ? 1 : 2,
    message_text: `d${i}`, message_type: 'text', is_hidden: false, read_status: false,
    reply_to_id: i > 0 ? i : null, // every message quotes its predecessor
    created_at: new Date(Date.UTC(2026, 7, 14, 11, 0, i)).toISOString(),
    reactionRows: [{ emoji: '🔥', user_id: 2 }],
  }));

  scriptDmThread(mk(1));
  const resOne = await call('GET', '/api/dm/2?limit=100');
  assert.strictEqual(resOne.status, 200, resOne.text);
  const countForOne = log.length;

  handlers = []; log = [];
  scriptDmThread(mk(50));
  const resMany = await call('GET', '/api/dm/2?limit=100');
  assert.strictEqual(resMany.status, 200, resMany.text);
  assert.strictEqual(resMany.body.messages.length, 50);

  assert.ok(log.length - countForOne <= 1,
    `query count grew with the page: ${countForOne} for 1 message, ${log.length} for 50`);
  // Constant, like the flock twin above.
  assert.ok(log.length <= 7, `constant part grew: ${log.length} queries for a 50-message page`);
});
