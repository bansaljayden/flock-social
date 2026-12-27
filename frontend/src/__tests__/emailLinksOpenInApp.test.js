/** services/pushNavigation.js now loads the same page inside the app. */
import { emailLinkFromUrl, openEmailLink } from '../services/pushNavigation';

const fs = require('fs');
const path = require('path');

const SELECTOR = '0123456789abcdef'.repeat(2);
const TOKEN = `${SELECTOR}.${'Ab-_'.repeat(11)}`;
const VERIFY = `https://flockcorp.com/verify-email#token=${TOKEN}`;
const RESET = `https://flockcorp.com/reset-password#token=${TOKEN}`;

beforeEach(() => sessionStorage.clear());

describe('which links are email links', () => {
  test('both pages, with the token still in the fragment', () => {
    expect(emailLinkFromUrl(VERIFY)).toEqual({ href: `/verify-email#token=${TOKEN}`, selector: SELECTOR });
    expect(emailLinkFromUrl(RESET).href).toBe(`/reset-password#token=${TOKEN}`);
  });

  test('a token a mail client moved to the query is put back in the fragment', () => {
    expect(emailLinkFromUrl(`https://flockcorp.com/verify-email?token=${TOKEN}`).href).toBe(`/verify-email#token=${TOKEN}`);
  });

  test('nothing else is: other pages, other hosts, broken tokens, other schemes', () => {
    for (const url of [
      null, '', 'nonsense', 'https://flockcorp.com/i/abc', 'https://flockcorp.com/verify-email',
      'https://flockcorp.com/verify-email#token=short', `https://example.com/verify-email#token=${TOKEN}`,
      `http://flockcorp.com/verify-email#token=${TOKEN}`, `https://flockcorp.com/verify-email/x#token=${TOKEN}`,
    ]) expect(emailLinkFromUrl(url)).toBeNull();
  });
});

describe('opening one', () => {
  test('a tap while the app is running opens it, as often as it is tapped', () => {
    const go = jest.fn();
    expect(openEmailLink(VERIFY, { go })).toBe(true);
    expect(openEmailLink(VERIFY, { go })).toBe(true);
    expect(go).toHaveBeenCalledTimes(2);
  });

  test('the link the app was launched with opens once, so the app can load after it', () => {
    const go = jest.fn();
    expect(openEmailLink(RESET, { launch: true, go })).toBe(true);
    expect(openEmailLink(RESET, { launch: true, go })).toBe(true);
    expect(go).toHaveBeenCalledTimes(1);
  });

  test('any other link is left to the router', () => {
    const go = jest.fn();
    expect(openEmailLink('https://flockcorp.com/i/abc', { go })).toBe(false);
    expect(go).not.toHaveBeenCalled();
  });
});

test('neither page shows the website\'s page-view question', () => {
  const index = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8').replace(/\r\n/g, '\n');
  for (const route of ["path === '/reset-password') {", "path === '/verify-email') {"]) {
    const at = index.lastIndexOf(route);
    const branch = index.slice(at, index.indexOf('} else if', at));
    expect(branch).toContain('root.render(');
    expect(branch).not.toContain('<ConsentBanner');
  }
});

test("a venue sign-up's confirm link keeps its flag, and a reset link never gains one", () => {
  expect(emailLinkFromUrl(`${VERIFY}&venue=1`)).toEqual({ href: `/verify-email#token=${TOKEN}&venue=1`, selector: SELECTOR });
  expect(emailLinkFromUrl(`${VERIFY}&venue=true`).href).toBe(`/verify-email#token=${TOKEN}`);
  expect(emailLinkFromUrl(`https://flockcorp.com/reset-password#token=${TOKEN}&venue=1`).href).toBe(`/reset-password#token=${TOKEN}`);
});

test('the venue sign-up tells the server, the plain one does not, and a resend follows the stored intent', () => {
  const fs = require('fs');
  const path = require('path');
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
  expect(read('components/auth/VenueLoginScreen.js')).toContain('await signup(name, email, password, askAge ? dob : undefined, { venue: true, claim: invited?.token });');
  expect(read('components/auth/SignupScreen.js')).toContain('await signup(name, email, password, askAge ? dob : undefined);');
  const api = read('services/api.js');
  expect(api).toMatch(/export async function signup\(name, email, password, dateOfBirth, \{ venue = false, venueInvite, claim \} = \{\}\) \{\s*const body = \{ name, email, password \};[\s\S]{0,160}?if \(venue\) body\.venue = true;/);
  // The stored intent is the default; a caller can say which link it is (venueLinkResend.test.js).
  expect(api).toMatch(/export async function resendVerificationEmail\(\{ venue = hasVenueIntent\(\) \} = \{\}\) \{[\s\S]{0,300}?request\('\/api\/auth\/resend-verification', venue\s*\? \{ method: 'POST', body: JSON\.stringify\(\{ venue: true \}\) \}\s*: \{ method: 'POST' \}\);/);
});
