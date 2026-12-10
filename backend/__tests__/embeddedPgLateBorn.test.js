/**
 * THE CHILDREN A POSTMASTER FORKS ON ITS WAY OUT.
 *
 * helpers/embeddedPgPort.js lists a postmaster's family before it stops it and
 * ends whatever of that family is left afterwards. On Windows the stop ends
 * the children first, and a postmaster that sees a child die starts recovery
 * and forks a new set before its own end arrives. That set was born after the
 * list was made, so the sweep never knew it: it stayed, with no parent,
 * holding the suite's data directory. `lateBorn` names that set from a table
 * read after the stop. These are its rules, on plain tables.
 *
 * HOW TO RUN
 *   cd backend && node --test __tests__/embeddedPgLateBorn.test.js
 */

const test = require('node:test');
const assert = require('node:assert');

const { descendantsOf, lateBorn } = require('./helpers/embeddedPgPort');

// pid -> { parent, created } as postgresProcessTable returns it; births are
// tick counts in text.
const tableOf = (rows) => new Map(rows.map(([pid, parent, created]) => [pid, { parent, created: String(created) }]));

const ROOT = { pid: 500, created: '1000' };

test('the set forked after the family was listed is named, and the listed family is not', () => {
  const before = tableOf([[500, 77, 1000], [501, 500, 1010], [502, 500, 1011]]);
  const family = descendantsOf(ROOT, before);
  assert.deepStrictEqual(family.map((e) => e.pid).sort(), [501, 502]);

  // After the stop: the postmaster is gone, one of the old children is still
  // on its way out, and three new ones name the dead postmaster as parent.
  const after = tableOf([[502, 500, 1011], [510, 500, 2000], [511, 500, 2001], [512, 500, 2002]]);
  assert.deepStrictEqual(lateBorn(ROOT, family, after).map((e) => e.pid).sort(), [510, 511, 512]);
});

test('a child of a late child is found too', () => {
  const after = tableOf([[510, 500, 2000], [520, 510, 2100]]);
  assert.deepStrictEqual(lateBorn(ROOT, [], after).map((e) => e.pid).sort(), [510, 520]);
});

test('a process older than the postmaster is a stranger whose parent pid was recycled', () => {
  // Born before the postmaster was: it cannot be its child, whatever parent
  // pid Windows still records for it.
  const after = tableOf([[300, 500, 900], [510, 500, 2000]]);
  assert.deepStrictEqual(lateBorn(ROOT, [], after).map((e) => e.pid), [510]);
});

test('other postmasters and their families are left alone', () => {
  const after = tableOf([[600, 78, 1500], [601, 600, 1510], [602, 600, 1511], [510, 500, 2000]]);
  assert.deepStrictEqual(lateBorn(ROOT, [], after).map((e) => e.pid), [510]);
});

test('when the pid has a new owner nothing is named', () => {
  // Another suite's postmaster took pid 500. Its children name 500 as parent
  // and were born after our postmaster: indistinguishable, so none is touched.
  const after = tableOf([[500, 79, 3000], [530, 500, 3010], [531, 500, 3011]]);
  assert.deepStrictEqual(lateBorn(ROOT, [], after), []);
});

test('the postmaster still in the table under its own birth changes nothing', () => {
  // A stop that timed out: the postmaster is alive and its children are its
  // family, late or not.
  const after = tableOf([[500, 77, 1000], [501, 500, 1010], [510, 500, 2000]]);
  assert.deepStrictEqual(lateBorn(ROOT, [{ pid: 501, created: '1010' }], after).map((e) => e.pid), [510]);
});

test('no root or no table is nothing to do', () => {
  assert.deepStrictEqual(lateBorn(null, [], tableOf([[510, 500, 2000]])), []);
  assert.deepStrictEqual(lateBorn(ROOT, [], null), []);
  assert.deepStrictEqual(lateBorn(ROOT, null, tableOf([])), []);
});
