/**
 * A SAVED NAME OR PHOTO REACHES THE ACCOUNT'S OPEN CONNECTIONS AT ONCE.
 *
 * Every socket handler speaks from `socket.user`, a snapshot taken at the
 * handshake and refreshed by the session re-check once a minute. For up to a
 * minute after a rename, each message the person sent went out under the old
 * name, and a new photo likewise. sockets/handlers.js refreshLiveIdentity
 * patches the snapshot in place; the routes that write those two columns call
 * it with what they wrote.
 *
 * HOW TO RUN
 *   cd backend && node --test __tests__/liveIdentityAfterProfileSave.test.js
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

require('../config/database');
const {
  trackUserSocket,
  clearBuckets,
  refreshLiveIdentity,
  __resetRateLimiters,
} = require('../sockets/handlers');

// The one part of io this touches: the map of live sockets by id.
function ioHolding(sockets) {
  const byId = new Map(sockets.map((s) => [s.id, s]));
  return { sockets: { sockets: byId } };
}

function connection(id, user) {
  return { id, user: { ...user }, disconnect() {} };
}

test('a new name is on every open connection of that account, and on nobody else\'s', () => {
  __resetRateLimiters();
  const phone = connection('phone', { id: 7, name: 'Sam', role: 'user', profile_image_url: 'old.png' });
  const laptop = connection('laptop', { id: 7, name: 'Sam', role: 'user', profile_image_url: 'old.png' });
  const other = connection('other', { id: 8, name: 'Sam', role: 'user', profile_image_url: null });
  const io = ioHolding([phone, laptop, other]);
  for (const s of [phone, laptop, other]) trackUserSocket(io, s);

  // Handlers close over the object once, so it has to be the same object after.
  const held = phone.user;
  assert.strictEqual(refreshLiveIdentity(io, 7, { name: 'Samira' }), 2);
  assert.strictEqual(phone.user, held);
  assert.strictEqual(phone.user.name, 'Samira');
  assert.strictEqual(laptop.user.name, 'Samira');
  assert.strictEqual(other.user.name, 'Sam');
  // Nothing else on the snapshot moved.
  assert.strictEqual(phone.user.profile_image_url, 'old.png');
  assert.strictEqual(phone.user.role, 'user');
});

test('a photo is replaced, and null takes it down; an absent key leaves it alone', () => {
  __resetRateLimiters();
  const phone = connection('phone', { id: 7, name: 'Sam', profile_image_url: 'old.png' });
  const io = ioHolding([phone]);
  trackUserSocket(io, phone);

  refreshLiveIdentity(io, 7, { profile_image_url: 'new.png' });
  assert.strictEqual(phone.user.profile_image_url, 'new.png');
  refreshLiveIdentity(io, 7, { name: 'Samira' });
  assert.strictEqual(phone.user.profile_image_url, 'new.png');
  refreshLiveIdentity(io, 7, { profile_image_url: null });
  assert.strictEqual(phone.user.profile_image_url, null);
  assert.strictEqual(phone.user.name, 'Samira');
});

test('only a name and a photo can be written, whatever the caller passes', () => {
  __resetRateLimiters();
  const phone = connection('phone', { id: 7, name: 'Sam', role: 'user', is_banned: false, token_version: 3 });
  const io = ioHolding([phone]);
  trackUserSocket(io, phone);

  assert.strictEqual(refreshLiveIdentity(io, 7, { role: 'admin', id: 8, is_banned: true, token_version: 9 }), 0);
  refreshLiveIdentity(io, 7, { name: 'Samira', role: 'admin', id: 8 });
  assert.deepStrictEqual(phone.user, { id: 7, name: 'Samira', role: 'user', is_banned: false, token_version: 3 });
  // An empty or non-text name is not a name.
  refreshLiveIdentity(io, 7, { name: '' });
  refreshLiveIdentity(io, 7, { name: null });
  refreshLiveIdentity(io, 7, { name: { toString: () => 'x' } });
  assert.strictEqual(phone.user.name, 'Samira');
});

test('nobody connected, a closed connection and a missing io are all nothing to do', () => {
  __resetRateLimiters();
  assert.strictEqual(refreshLiveIdentity(ioHolding([]), 7, { name: 'Samira' }), 0);

  const phone = connection('phone', { id: 7, name: 'Sam' });
  const io = ioHolding([phone]);
  trackUserSocket(io, phone);
  assert.strictEqual(refreshLiveIdentity(null, 7, { name: 'Samira' }), 0);
  assert.strictEqual(refreshLiveIdentity(undefined, 7, { name: 'Samira' }), 0);
  assert.strictEqual(phone.user.name, 'Sam');

  clearBuckets(phone);
  assert.strictEqual(refreshLiveIdentity(io, 7, { name: 'Samira' }), 0);
  assert.strictEqual(phone.user.name, 'Sam');
});

test('the id arrives as text from some callers and still finds the account', () => {
  __resetRateLimiters();
  const phone = connection('phone', { id: 7, name: 'Sam' });
  const io = ioHolding([phone]);
  trackUserSocket(io, phone);
  assert.strictEqual(refreshLiveIdentity(io, '7', { name: 'Samira' }), 1);
  assert.strictEqual(phone.user.name, 'Samira');
});

test('every route that writes a name or a photo hands it to the open connections', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'routes', 'users.js'), 'utf8').replace(/\r\n/g, '\n');

  // The three photo writers: each statement is followed by the call, before
  // the answer.
  const photoWrites = source.split("SET profile_image_url = ").slice(1);
  assert.strictEqual(photoWrites.length, 3, 'a fourth writer of profile_image_url needs the call too');
  for (const after of photoWrites) {
    const untilAnswer = after.slice(0, after.indexOf('res.json('));
    assert.match(untilAnswer, /refreshLiveIdentity\(req\.app\.get\('io'\), req\.user\.id, \{ profile_image_url: (dataUrl|null|url) \}\)/);
  }

  // The profile save: the name the row now holds, and not after a password
  // change, which has just closed every connection.
  assert.match(
    source,
    /if \(name && !hashedPassword\) \{\n\s+refreshLiveIdentity\(req\.app\.get\('io'\), req\.user\.id, \{ name: result\.rows\[0\]\.name \}\);/,
  );
  // And these are the only writers of users.name outside sign-up.
  assert.strictEqual(source.split('SET name = COALESCE($1, name)').length - 1, 1);
});
