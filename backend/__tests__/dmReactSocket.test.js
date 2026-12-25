const test = require('node:test');
const assert = require('node:assert');
const answerSql = require('./helpers/answerSql');
const { fakeSocket, fakeIo } = require('./helpers/fakeChatSocket');

process.env.JWT_SECRET = 'dm-react-socket-test-secret';

const pool = require('../config/database');
const { registerHandlers, __resetRateLimiters } = require('../sockets/handlers');

// App Store version 1.0 sends a DM reaction as { dmId, emoji, receiverId } over these two
// events and calls REST only when its socket is down.
const AVA = { id: 1, name: 'Ava' };
const BO = 7;
const HEART = '❤️';

let messages;
let reactions;
let blocked;

const script = [
  [/^SELECT 1 WHERE EXISTS/, () => [{ ok: 1 }]],
  [/FROM user_blocks/, () => (blocked ? [{ ok: 1 }] : [])],
  [/FROM direct_messages WHERE id = \$1/, ([id], sql) => {
    const m = messages.get(id);
    if (!m || (/is_hidden/.test(sql) && m.is_hidden)) return [];
    return [{ sender_id: m.sender_id, receiver_id: m.receiver_id }];
  }],
  [/^INSERT INTO dm_emoji_reactions/, ([dmId, userId, emoji]) => {
    reactions.push({ dmId, userId, emoji });
    return [];
  }],
  [/^DELETE FROM dm_emoji_reactions/, ([dmId, userId, emoji]) => {
    const kept = reactions.filter((r) => !(r.dmId === dmId && r.userId === userId && r.emoji === emoji));
    const removed = reactions.length - kept.length;
    reactions = kept;
    return removed ? [{ dm_id: dmId }] : [];
  }],
];

pool.query = (sql, params) => answerSql(script, null, sql, params);

test.after(() => { pool.end?.().catch(() => {}); });

function connect() {
  __resetRateLimiters();
  messages = new Map([[5, { sender_id: BO, receiver_id: AVA.id }]]);
  reactions = [];
  blocked = false;
  const io = fakeIo();
  const socket = fakeSocket('s1', AVA);
  registerHandlers(io, socket);
  socket.emitted.length = 0;
  return { io, socket };
}

const fire = (socket, event, data) => socket.handlers.get(event)(data);
const told = (io, socket) => [
  ...socket.emitted.map((e) => [e.target, e.event, e.payload]),
  ...io.emitted.map((e) => [e.room, e.event, e.payload]),
];

test('a reaction sent through dm_react is stored and both people are told', async () => {
  const { io, socket } = connect();

  await fire(socket, 'dm_react', { dmId: 5, emoji: HEART, receiverId: BO });

  assert.deepStrictEqual(reactions, [{ dmId: 5, userId: AVA.id, emoji: HEART }]);
  const payload = { dmId: 5, emoji: HEART, userId: AVA.id, userName: 'Ava' };
  assert.deepStrictEqual(told(io, socket), [
    [`user:${BO}`, 'dm_reaction_added', payload],
    [`user:${AVA.id}`, 'dm_reaction_added', payload],
  ]);
});

test('a reaction taken back through dm_remove_react is removed and both people are told', async () => {
  const { io, socket } = connect();
  reactions = [{ dmId: 5, userId: AVA.id, emoji: HEART }];

  await fire(socket, 'dm_remove_react', { dmId: 5, emoji: HEART, receiverId: BO });

  assert.deepStrictEqual(reactions, []);
  const payload = { dmId: 5, emoji: HEART, userId: AVA.id };
  assert.deepStrictEqual(told(io, socket), [
    [`user:${BO}`, 'dm_reaction_removed', payload],
    [`user:${AVA.id}`, 'dm_reaction_removed', payload],
  ]);
});

test('dm_react stores nothing and tells nobody when the REST route would refuse', async () => {
  const refused = {
    'a word': () => ({ dmId: 5, emoji: 'lol' }),
    'a message taken down': () => { messages.get(5).is_hidden = true; return { dmId: 5, emoji: HEART }; },
    'a message between two other people': () => { messages.set(6, { sender_id: BO, receiver_id: 9 }); return { dmId: 6, emoji: HEART }; },
    'a blocked pair': () => { blocked = true; return { dmId: 5, emoji: HEART }; },
  };
  for (const [name, arrange] of Object.entries(refused)) {
    const { io, socket } = connect();
    await fire(socket, 'dm_react', arrange());
    assert.deepStrictEqual(reactions, [], name);
    assert.deepStrictEqual(told(io, socket), [], name);
  }
});
