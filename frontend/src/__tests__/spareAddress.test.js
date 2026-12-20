/** A visitor on Cloudflare's spare address is sent to the same page on the real one. */
import fs from 'fs';
import path from 'path';
import { realAddressFor } from '../lib/spareAddress';

test.each([
  ['https://flockcorp.pages.dev/', 'https://www.flockcorp.com/'],
  ['https://flockcorp.pages.dev/app?flock=12', 'https://www.flockcorp.com/app?flock=12'],
  ['https://flockcorp.pages.dev/i/AbC123#yes', 'https://www.flockcorp.com/i/AbC123#yes'],
])('%s goes to %s', (from, to) => {
  expect(realAddressFor(new URL(from))).toBe(to);
});

test.each([
  ['the real site', 'https://www.flockcorp.com/app'],
  ['a single deployment being checked', 'https://4383b993.flockcorp.pages.dev/app'],
  ['a development machine', 'http://localhost:3000/app'],
  ['the iPhone app', 'capacitor://localhost/'],
  ['the Android app', 'https://localhost/'],
])('%s stays where it is', (_label, url) => {
  expect(realAddressFor(new URL(url))).toBeNull();
});

test('a missing location is not an error', () => {
  expect(realAddressFor(undefined)).toBeNull();
});

test('the page asks before it draws anything', () => {
  const index = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8').replace(/\r\n/g, '\n');
  const at = index.indexOf('if (realAddress) window.location.replace(realAddress);');
  expect(at).toBeGreaterThan(0);
  expect(at).toBeLessThan(index.indexOf('installPress();'));
  expect(at).toBeLessThan(index.indexOf('createRoot('));
});
