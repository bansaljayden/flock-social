// A read that failed is never rendered as a thing that is empty. From a
// sweep of the swallowed catches in App.js, 2026-09-04.
const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const app = read('App.js');
const chat = read('screens/ChatDetail.js');
const profile = read('screens/ProfileSettings.js');

test('a vote tally that could not be read says so, with a retry', () => {
  expect(app).toMatch(/const \[votesError, setVotesError\] = useState\(''\);/);
  /* The catch no longer ends the chain — a .finally clears votesLoadingFor
     after BOTH settlements, or a failed load would leave the panel showing
     "Loading the votes..." for ever. So the error assignment is matched
     without the terminator, and the clear is asserted separately. */
  // The server's sentence when api.js wrote one for people (userMessage).
  expect(app).toMatch(/\.catch\(\(err\) => setVotesError\(userMessage\(err, 'The votes are not loading right now\.'\)\)\)/);
  expect(app).toMatch(/\.finally\(\(\) => setVotesLoadingFor\(/);
  expect(app).toMatch(/setVotesError\(''\);/);
  expect(chat).toMatch(/\) : votesError \? \(/);
  // The failure is said in the read's own words, in an alert, over a retry.
  expect(chat).toMatch(/<div role="alert"[^>]*>\s*<BirdieStill[^>]*\/>\s*<p [^>]*>\{votesError\}<\/p>/);
  expect(chat).toMatch(/onClick=\{\(\) => loadFlockVotes\(selectedFlockId\)\}/);
});

test('a streak that was never read is a dash, not a zero', () => {
  expect(app).toMatch(/const \[streak, setStreak\] = useState\(null\);/);
  expect(app).toMatch(/setStreak\(typeof d\.streak === 'number' \? d\.streak : null\);/);
  // The flame is lit only for a streak above zero (youScreenEmptyStats.test.js).
  expect(profile).toMatch(/\{ l: 'Streak', v: streak \?\? '\\u2013', hasIcon: streak > 0 \}/);
});

test('a flocks list that failed to load is a dash on the profile too', () => {
  expect(profile).toMatch(/\{ l: 'Flocks', v: flocksError \? '\\u2013' : flocks\.length \}/);
  expect(profile).toMatch(/^  flocksError,$/m);
  expect(app).toMatch(/^\s+flocksError,$/m);
});
