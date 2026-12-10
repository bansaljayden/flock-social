/**
 * THE "SOMEBODY JOINED" EVENT SAYS HOW MANY ARE GOING.
 *
 * Its readers used to add one to the count they held. For a joiner who had
 * already answered the invite link as a guest that counted one person twice
 * on every card that had never loaded the plan's guest rows: the retired
 * guest row is announced as removed first, and such a card has nothing to
 * remove. utils/guestRsvp.js goingCount reads the number after the join and
 * both doors that announce a join send it.
 *
 * HOW TO RUN
 *   cd backend && node --test __tests__/joinAnnouncesGoingCount.test.js
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { goingCount, GOING_COUNT_SQL } = require('../utils/guestRsvp');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n');

test('accepted members plus the link guests who said yes and are still up', async () => {
  const asked = [];
  const query = async (sql, params) => { asked.push([sql, params]); return { rows: [{ members: 3, guests: 2 }] }; };
  assert.strictEqual(await goingCount(query, 41), 5);
  assert.deepStrictEqual(asked, [[GOING_COUNT_SQL, [41]]]);

  assert.match(GOING_COUNT_SQL, /FROM flock_members WHERE flock_id = \$1 AND status = 'accepted'/);
  // A retired or taken-down guest answer is not somebody going.
  assert.match(GOING_COUNT_SQL, /FROM guest_rsvps WHERE flock_id = \$1 AND status = 'in'\s+AND COALESCE\(is_hidden, false\) = false/);
});

test('the driver hands counts back as text on some paths, and they still add', async () => {
  assert.strictEqual(await goingCount(async () => ({ rows: [{ members: '3', guests: '0' }] }), 41), 3);
});

test('a count that cannot be read is null, never a throw and never a wrong number', async () => {
  assert.strictEqual(await goingCount(async () => { throw new Error('connection lost'); }, 41), null);
  assert.strictEqual(await goingCount(async () => ({ rows: [] }), 41), null);
  assert.strictEqual(await goingCount(async () => undefined, 41), null);
  assert.strictEqual(await goingCount(async () => ({ rows: [{ members: null, guests: undefined }] }), 41), null);
  assert.strictEqual(await goingCount(async () => ({ rows: [{ members: 'x', guests: 1 }] }), 41), null);
});

test('it matches what the guest answer\'s own announcement counts', () => {
  // routes/guest.js announceGuestRsvp sends `going` on the guest_rsvp event.
  // The two numbers land on the same card field, so they are the same sum.
  const guest = read('routes/guest.js');
  const announce = guest.slice(guest.indexOf('async function announceGuestRsvp('), guest.indexOf('await broadcastGuestRsvp(io, link.flock_id, {'));
  assert.match(announce, /FROM flock_members WHERE flock_id = \$1 AND status = 'accepted'\)::int AS members/);
  assert.match(announce, /FROM guest_rsvps WHERE flock_id = \$1 AND status = 'in'\s+AND COALESCE\(is_hidden, false\) = false\)::int AS guests/);
});

test('both doors that announce a join read it after the join and send it', () => {
  const flocks = read('routes/flocks.js');
  const accept = flocks.slice(flocks.indexOf("ownAvatar(req.user.id).then(async (userImage) => {"), flocks.indexOf('res.json({ member });'));
  assert.match(accept, /const going = await goingCount\(\(q, p\) => pool\.query\(q, p\), flockId\);/);
  assert.match(accept, /'flock_invite_responded', \{[\s\S]*action: 'accepted',\n\s+\.\.\.\(going == null \? \{\} : \{ going \}\),/);
  // After the commit, on the pool: a count read inside the join's transaction
  // could be announced for a join that then rolled back.
  assert.ok(flocks.indexOf("await joinClient.query('COMMIT');") < flocks.indexOf('const going = await goingCount('));

  const guest = read('routes/guest.js');
  const linkFrom = guest.indexOf('if (!joined) return;');
  const link = guest.slice(linkFrom, guest.indexOf("const host = await pool.query('SELECT creator_id, name FROM flocks WHERE id = $1'", linkFrom));
  assert.match(link, /const going = await goingCount\(\(q, p\) => pool\.query\(q, p\), link\.flock_id\);/);
  assert.match(link, /'flock_invite_responded', \{[\s\S]*action: 'accepted',\n\s+\.\.\.\(going == null \? \{\} : \{ going \}\),/);
  // The retired guest row is announced first, as before.
  assert.ok(link.indexOf("'content_removed'") < link.indexOf('const going = await goingCount('));

  // A decline changes nobody's going count and carries none.
  const decline = flocks.slice(flocks.indexOf("action: 'declined',") - 400, flocks.indexOf("action: 'declined',") + 40);
  assert.ok(!decline.includes('going'));
});
