import fs from 'fs';
import path from 'path';
import { initialOf, cutTo } from '../lib/initialOf';

const HALF = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/;

test('an avatar letter is a whole character', () => {
  expect(['\u{1F98B} Mia', ' ana', '\u00e9lodie', '', null, undefined].map(initialOf)).toEqual(['\u{1F98B}', 'A', '\u00c9', '?', '?', '?']);
});

test('a bio cut at its limit never ends in half an emoji', () => {
  expect(cutTo('abc\u{1F98B}', 4)).toBe('abc');
  expect(cutTo('abc\u{1F98B}', 5)).toBe('abc\u{1F98B}');
  expect(cutTo('abc', 2)).toBe('ab');
  expect(cutTo(null, 2)).toBe('');
  expect(HALF.test('abc\u{1F98B}'.slice(0, 4))).toBe(true);
});

test('no screen takes a name\'s first code unit itself', () => {
  const src = path.join(__dirname, '..');
  const found = [];
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== '__tests__') walk(full); return; }
    if (!/\.js$/.test(e.name) || /\.test\.js$/.test(e.name)) return;
    fs.readFileSync(full, 'utf8').split('\n').forEach((line, i) => {
      if (/name(?: \|\| '[^']*'\))?\??\.?(?:\[0\]|trim\(\)\.charAt\(0\)|charAt\(0\))\??\.toUpperCase/i.test(line)) found.push(`${path.relative(src, full)}:${i + 1}`);
    });
  });
  walk(src);
  expect(found).toEqual([]);
});
