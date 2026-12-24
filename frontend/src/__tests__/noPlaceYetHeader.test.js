/** A new plan with no place on it said "Still voting" in its chat header, with nothing to vote on. */

const fs = require('fs');
const path = require('path');

const CHAT = fs.readFileSync(path.join(__dirname, '..', 'screens', 'ChatDetail.js'), 'utf8').replace(/\r\n/g, '\n');

const rule = /const noPlaceYet = ([^\n]+);/.exec(CHAT);
const noPlaceYet = new Function('votesLoaded', 'flock', `return ${rule[1]};`);

test('nothing on the table once the vote has loaded, and no place pinned', () => {
  expect(noPlaceYet(true, { votes: [], venue: 'TBD' })).toBe(true);
  expect(noPlaceYet(true, { venue: null })).toBe(true);
});

test('a place to vote on, a pinned place, or a vote still loading keeps "Still voting"', () => {
  expect(noPlaceYet(true, { votes: [{ venue: 'Kome', voters: [] }], venue: 'TBD' })).toBe(false);
  expect(noPlaceYet(true, { votes: [], venue: 'The Wren Room' })).toBe(false);
  expect(noPlaceYet(false, { votes: [], venue: 'TBD' })).toBe(false);
});

test('the header says it only for an open plan', () => {
  expect(CHAT).toMatch(/flock\.status === 'confirmed' \? 'Locked in' : flock\.status === 'completed' \? 'Done' : flock\.status === 'cancelled' \? \(wasCalledOff\(flock\.status, flock\.eventTime\) \? 'Called off' : 'Over'\) : noPlaceYet \? 'No place yet' : 'Still voting'/);
});
