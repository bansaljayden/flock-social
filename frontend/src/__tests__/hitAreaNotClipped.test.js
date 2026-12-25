/**
 * .hit44 (index.css) leaves the paint alone and lays a transparent 44x44 box over the
 * button with a ::after, so a 14px icon is still a 44px target.
 */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..');

function sourceFiles(dir = SRC, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, out);
    else if (/\.jsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

test('the index.css rule this relies on is still a ::after box', () => {
  const css = fs.readFileSync(path.join(SRC, 'index.css'), 'utf8');
  expect(css).toMatch(/\.hit44::after \{[\s\S]{0,200}width: max\(100%, 44px\);[\s\S]{0,60}height: max\(100%, 44px\);/);
});

test('no icon-only hit44 button clips its own finger box', () => {
  const files = sourceFiles();
  expect(files.length).toBeGreaterThan(50);
  const offenders = [];
  for (const file of files) {
    fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, i) => {
      if (!/<button[^>]*className="hit44[^"]*"/.test(line)) return;
      if (/padding: 0[,\s}]/.test(line) && /overflow: 'hidden'/.test(line)) offenders.push(`${path.relative(SRC, file)}:${i + 1}`);
    });
  }
  expect(offenders).toEqual([]);
});

// The moderation console's two text buttons had no box at all: Refresh
// measured 66 by 21 and "Hide evidence access" 125 by 20 in the same crawl.
test('the moderation console\'s Refresh and evidence toggle carry the 44px box', () => {
  const console_ = fs.readFileSync(path.join(SRC, 'website', 'ModerationDashboard.js'), 'utf8').replace(/\r\n/g, '\n');
  expect(console_).toMatch(/<button\n\s*className="hit44"\n\s*onClick=\{\(\) => load\(\{ background: true \}\)\}/);
  expect(console_).toContain('<button className="hit44" onClick={toggleEvidence} style={S.evidenceToggle}>');
});

test('every decision on the moderation console carries it too, so Ban is not hit by a thumb meant for Warn', () => {
  const console_ = fs.readFileSync(path.join(SRC, 'website', 'ModerationDashboard.js'), 'utf8');
  const decisions = console_.match(/<button[^>]*onClick=\{\(\) => (?:act\(r, |onDecide\()[^>]*>/g);
  expect(decisions).toHaveLength(8);
  decisions.forEach((b) => expect(b).toContain('className="hit44"'));
});

test("Roost's two question toggles are taller than their words and carry the box", () => {
  const chat = fs.readFileSync(path.join(SRC, 'components', 'VenueAdvisorChat.js'), 'utf8').replace(/\r\n/g, '\n');
  expect(chat).toContain("const QUIET_TOGGLE_STYLE = { ...QUIET_LINK_STYLE, padding: '8px 0' };");
  for (const words of ["'Fewer questions' : 'More questions'", "'Hide suggested questions' : 'Suggested questions'"]) {
    const at = chat.indexOf(words);
    expect(at).toBeGreaterThan(0);
    const button = chat.slice(chat.lastIndexOf('<button', at), at);
    expect(button).toContain('className="hit44"');
    expect(button).toContain('style={QUIET_TOGGLE_STYLE}');
  }
});

test('the interest x is a hit44 button with no overflow of its own', () => {
  const settings = fs.readFileSync(path.join(SRC, 'screens', 'ProfileSettings.js'), 'utf8');
  const line = settings.split(/\r?\n/).find((l) => l.includes('aria-label={`Remove ${interest}`}'));
  expect(line).toMatch(/className="hit44"/);
  expect(line).not.toMatch(/overflow:/);
});

test("a deal's or event's Edit sits a full tap box from its Delete", () => {
  const dash = fs.readFileSync(path.join(SRC, 'screens', 'VenueDashboard.js'), 'utf8').replace(/\r\n/g, '\n');
  // 26px icons under 44px boxes: an 18px gap puts the boxes side by side.
  const pairs = dash.match(/<div style=\{\{ display: 'flex', gap: '\d+px' \}\}>\n(?:\s*\{\/\*[\s\S]{0,260}?\*\/\}\n)?\s*\{!hidden && \(\n\s*<button aria-label=\{(?:promo|event)\.title \? `Edit [^>]*className="hit44"/g);
  expect(pairs).toHaveLength(2);
  pairs.forEach((pair) => expect(pair).toContain("gap: '18px'"));
});

test("the guest page's small links in its bands and both wordmarks carry the box", () => {
  const guest = fs.readFileSync(path.join(SRC, 'website', 'GuestInvite.js'), 'utf8');
  expect(guest.match(/className="gi-join-link hit44"/g)).toHaveLength(3);
  expect(guest).not.toContain('className="gi-join-link"');
  expect(guest).toContain('<a className="gi-mark hit44" href="/">');
  expect(fs.readFileSync(path.join(SRC, 'website', 'PlanLink.js'), 'utf8')).toContain('<a className="pl-mark hit44" href="/">Flock</a>');
});
