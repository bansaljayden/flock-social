const fs = require('fs');
const path = require('path');

test('the vote line ends in one full stop when the place name already ends in one', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'website', 'GuestInvite.js'), 'utf8');
  const m = /say\('vote', `Counted\. You picked \$\{(.+?)\}\.`\);/.exec(src);
  expect(m).not.toBeNull();
  // eslint-disable-next-line no-new-func
  const named = new Function('venueName', `return ${m[1]};`);
  expect(named('Hearthstone Slice Co.')).toBe('Hearthstone Slice Co');
  expect(named('Morning Ridge Coffee House')).toBe('Morning Ridge Coffee House');
});
