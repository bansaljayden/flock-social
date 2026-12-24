const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(SRC, ...p), 'utf8').replace(/\r\n/g, '\n');

const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
  const full = path.join(dir, d.name);
  if (d.isDirectory()) return d.name === '__tests__' || d.name === 'node_modules' ? [] : walk(full);
  return /\.(js|jsx|css)$/.test(d.name) ? [full] : [];
});

describe('a locked-in plan is Locked in wherever its status shows', () => {
  test('nothing in the app or the site says Locked In', () => {
    const files = walk(SRC);
    // The reading is not blind: it sees the files that carry the status.
    for (const f of ['screens/FlockDetail.js', 'screens/ChatListScreen.js', 'lib/nestHero.js', 'website/GuestInvite.js']) {
      expect(files.map((x) => path.relative(SRC, x).split(path.sep).join('/'))).toContain(f);
    }
    const offenders = files
      .filter((f) => /Locked In\b|LOCKED IN(?! AT A BAR)/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(SRC, f));
    expect(offenders).toEqual([]);
  });

  test('the Nest, the plan screen, the Messages list, the chat header and the guest page each say it', () => {
    expect(read('lib', 'nestHero.js')).toMatch(/return \{ key: 'locked', label: 'Locked in' \};/);
    expect(read('lib', 'nestHero.js')).toMatch(/return \{ label: 'Locked in', tone: 'locked', icon: 'check' \};/);
    expect(read('screens', 'FlockDetail.js')).toContain("isConfirmed ? 'Locked in' : 'Planning'");
    expect(read('screens', 'ChatListScreen.js')).toContain("f.status === 'confirmed' ? 'Locked in'");
    expect(read('screens', 'ChatDetail.js')).toContain("flock.status === 'confirmed' ? 'Locked in'");
    expect(read('website', 'GuestInvite.js')).toContain('<span className="gi-tag gi-tag--locked">Locked in</span>');
  });
});
