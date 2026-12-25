/**
 * The app and the site are written in English only, so every date, time and count they
 * show is formatted in English too. Formatting in the browser's own language put
 * "vie, 25 de dic, 7:30 p.m." into English sentences on a Spanish phone.
 *
 * Left alone on purpose: lib/distance.js reads the language to pick miles or
 * kilometres, lib/proPricing.js formats the price in the store's currency, and
 * services/api.js and services/firebase.js only read the time zone.
 */

const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..');
const LEFT_ALONE = new Set([
  'lib/distance.js',
  'lib/proPricing.js',
  'lib/localeFormat.js',
  'services/api.js',
  'services/firebase.js',
]);

const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== '__tests__' && e.name !== 'node_modules') walk(full);
    } else if (e.name.endsWith('.js')) {
      files.push(full);
    }
  }
}(SRC));

const rel = (f) => path.relative(SRC, f).split(path.sep).join('/');

test('nothing shown is formatted in the browser language', () => {
  const found = [];
  for (const f of files) {
    if (LEFT_ALONE.has(rel(f))) continue;
    const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      if (/\.toLocale(Date|Time)?String\((\[\]|undefined|\))/.test(line)
        || /\blocale(Time|Date|DateTime)\([^;]*,\s*(\[\]|undefined)\s*[,)]/.test(line)) {
        found.push(`${rel(f)}:${i + 1}`);
      }
    });
  }
  expect(found).toEqual([]);
});

test('the guest page tells a guest to vote only while the place is still open', () => {
  const GUEST = fs.readFileSync(path.join(SRC, 'website', 'GuestInvite.js'), 'utf8').replace(/\r\n/g, '\n');
  expect(GUEST).toMatch(/: !settled && !onePlace && !\(guest && guest\.vote\)\n\s+\? "You're in\. Now say where\."\n\s+: `You're in\. \$\{host \|\| 'They'\} can see it\.`/);
  expect(GUEST.match(/Now say where/g)).toHaveLength(1);
});
