const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const raw = (src) => [...src.matchAll(/fontSize: *('[0-9.]+px'|\d+)/g)].map((m) => m[1]);

test.each([
  ['components', 'PaywallSheet.js'],
  ['components', 'chat', 'cards', 'PollCard.js'],
  ['components', 'chat', 'cards', 'BillCard.js'],
  ['components', 'chat', 'cards', 'LocationCard.js'],
  ['components', 'chat', 'cards', 'WhoIsHereCard.js'],
  ['components', 'chat', 'cards', 'VenueCardRow.js'],
  ['components', 'chat', 'cards', 'NudgeRow.js'],
  ['components', 'ErrorBoundary.js'],
])('%s/%s writes every size as a --t-* role', (...p) => {
  expect(raw(read(...p))).toEqual([]);
});

test('the report sheet keeps one literal, the 16px floor on its details box', () => {
  const src = read('components', 'ModerationSheet.js');
  expect(raw(src)).toEqual(["'16px'"]);
  expect(src).toMatch(/<textarea value=\{details\}.*fontSize: '16px'/);
});
