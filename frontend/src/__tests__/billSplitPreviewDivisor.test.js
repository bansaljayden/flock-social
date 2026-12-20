// The bill-split preview and the bill the server creates one tap later have to agree, or
// "~$18.50 each" turns into "$24.67 each" the moment the bill exists.
const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const backend = (p) => fs.readFileSync(path.join(__dirname, '..', '..', '..', 'backend', p), 'utf8');

test('every flock loader carries the server billable_count as billableCount', () => {
  const app = read('App.js');
  const loaders = app.match(/memberCount: f\.going_count \?\? f\.member_count \?\? 1,/g) || [];
  expect(loaders.length).toBe(3);
  const billable = app.match(/billableCount: f\.billable_count \?\? f\.member_count \?\? null,/g) || [];
  expect(billable.length).toBe(3);
  // member_count first would put the banned member back in the divisor.
  expect(app).not.toMatch(/billableCount: f\.member_count \?\?/);
});

test('the roster refresh divides by the count the server divides by', () => {
  const app = read('App.js');
  expect(app).toMatch(/billableCount: data\.flock\?\.billable_count \?\? data\.flock\?\.member_count \?\? accepted\.length,/);
  expect(app).not.toMatch(/billableCount: accepted\.length,/);
  expect(app).not.toMatch(/billableCount: data\.flock\?\.member_count \?\?/);
  expect(app).toMatch(/const hidden = Math\.max\(0, \(data\.flock\?\.member_count \?\? accepted\.length\) - members\.length\);/);
});

test('both reads send billable_count, counted on the roster /create splits across', () => {
  const flocks = backend('routes/flocks.js');
  const billing = backend('routes/billing.js');
  // /create's roster: accepted, and the account not banned.
  expect(billing).toMatch(/SELECT u\.id, u\.name FROM flock_members fm\s+JOIN users u ON u\.id = fm\.user_id AND u\.is_banned IS NOT TRUE\s+WHERE fm\.flock_id = \$1 AND fm\.status = 'accepted'/);
  // The count the reads send, with the same two conditions and no block
  // predicate, since a blocked member is still billed.
  const count = flocks.match(/const billableCountOf = \(flockIdCol\) => `([\s\S]*?)`;/);
  expect(count).not.toBeNull();
  expect(count[1]).toMatch(/JOIN users bu ON bu\.id = bfm\.user_id AND bu\.is_banned IS NOT TRUE/);
  expect(count[1]).toMatch(/bfm\.status = 'accepted'/);
  expect(count[1]).not.toMatch(/user_blocks/);
  // On the list (inside its lateral, read out as c.billable_count) and on the
  // plan read.
  expect(flocks).toMatch(/\$\{billableCountOf\('f\.id'\)\} AS billable_count\s*\) c ON TRUE/);
  expect(flocks).toMatch(/c\.billable_count,/);
  expect(flocks).toMatch(/\$\{billableCountOf\('f\.id'\)\} AS billable_count\s+FROM flocks f\s+JOIN users u ON u\.id = f\.creator_id\s+WHERE f\.id = \$1`/);
});

test('the bill-split preview divides by billableCount first', () => {
  const chat = read('screens/ChatDetail.js');
  expect(chat).toMatch(/Math\.max\(1, flock\.billableCount \?\? \(flock\.members\?\.length \|\| flock\.memberCount \|\| 1\)\)/);
  expect(chat).not.toMatch(/Math\.max\(1, flock\.members\?\.length \|\| flock\.memberCount \|\| 1\)/);
});
