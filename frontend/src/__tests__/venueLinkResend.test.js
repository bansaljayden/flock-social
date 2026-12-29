/** A new confirm link asked for from a venue load is a venue link, on a device with no stored intent too. */

import { resendVerificationEmail, userMessage } from '../services/api';
import { hasVenueIntent, rememberVenueIntent } from '../services/venueIntent';

const fs = require('fs');
const path = require('path');

jest.mock('socket.io-client', () => ({ io: () => ({ on() {}, off() {}, emit() {}, connect() {}, disconnect() {}, removeAllListeners() {} }) }));

const APP = fs.readFileSync(path.join(__dirname, '..', 'App.js'), 'utf8').replace(/\r\n/g, '\n');

function jsonRes(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (h) => (String(h).toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null) },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

beforeEach(() => {
  global.fetch = jest.fn(async () => jsonRes({ verificationSent: true, mailRefused: false }));
  localStorage.clear();
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => true });
});

// What the server was asked: the path, the method and the body of each request.
const asked = () => global.fetch.mock.calls.map(([url, options]) => ({
  path: String(url).slice(String(url).indexOf('/api/')),
  method: options.method,
  body: options.body ? JSON.parse(options.body) : null,
}));
const VENUE_LINK = [{ path: '/api/auth/resend-verification', method: 'POST', body: { venue: true } }];
const PLAIN_LINK = [{ path: '/api/auth/resend-verification', method: 'POST', body: null }];

describe('what the resend tells the server', () => {
  test('a caller that says venue gets a venue link with no intent stored', async () => {
    expect(hasVenueIntent()).toBe(false);
    await resendVerificationEmail({ venue: true });
    expect(asked()).toEqual(VENUE_LINK);
  });

  test('with nothing said, the stored intent decides', async () => {
    await resendVerificationEmail();
    expect(asked()).toEqual(PLAIN_LINK);

    global.fetch.mockClear();
    rememberVenueIntent();
    await resendVerificationEmail();
    expect(asked()).toEqual(VENUE_LINK);
  });

  test('a caller that says plain gets a plain link with the intent stored', async () => {
    rememberVenueIntent();
    await resendVerificationEmail({ venue: false });
    expect(asked()).toEqual(PLAIN_LINK);
  });
});

describe('a dead confirm link opened on a venue load', () => {
  // The effect as written, run against the real request function.
  const EFFECT = (() => {
    const from = APP.indexOf('useEffect(() => {', APP.indexOf('const deadLinkResentRef = useRef(false);'));
    const body = APP.slice(from + 'useEffect(() => {'.length);
    const end = body.search(/\n {2}\}, \[authUser[^\]]*\]\);/);
    if (from === -1 || end === -1) throw new Error('lift: the dead-link effect moved');
    return body.slice(0, end);
  })();

  async function opens({ venueLoginFlag, outcome = 'expired', verified = false }) {
    const notes = [];
    const out = [];
    new Function(
      'deadLinkResentRef', 'EMAIL_VERIFIED_OUTCOME', 'EMAIL_VERIFIED_COPY', 'authUser', 'venueLoginFlag',
      'resendVerificationEmail', 'hasVenueIntent', 'setAuthUser', 'setLinkNote', 'userMessage',
      EFFECT,
    )(
      { current: false }, outcome, { 1: 'Your email is confirmed.' }, { email: 'owner@example.com', email_verified: verified }, venueLoginFlag,
      (...args) => { const p = resendVerificationEmail(...args); out.push(p); return p; }, hasVenueIntent, () => {}, (n) => notes.push(n), userMessage,
    );
    await Promise.allSettled(out);
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    return notes;
  }

  test('asks for a venue link on a device that never stored the intent', async () => {
    const notes = await opens({ venueLoginFlag: true });
    expect(asked()).toEqual(VENUE_LINK);
    expect(notes).toEqual(['That link had expired, so a new one is on its way to owner@example.com. It lasts 24 hours.']);
  });

  test('a broken link gets the same', async () => {
    await opens({ venueLoginFlag: true, outcome: 'invalid' });
    expect(asked()).toEqual(VENUE_LINK);
  });

  test('an older link than the newest says where the working one is', async () => {
    const said = 'We just sent one. Check your inbox, then try again in under a minute.';
    global.fetch.mockImplementation(async () => jsonRes({ error: said }, 429));
    expect(await opens({ venueLoginFlag: false, outcome: 'invalid' })).toEqual([`That link no longer works. ${said}`]);
  });

  test('an account confirmed another way hears that it is, and is sent nothing', async () => {
    expect(await opens({ venueLoginFlag: false, outcome: 'invalid', verified: true })).toEqual(['Your email is confirmed.']);
    expect(asked()).toEqual([]);
  });

  test('a plain load asks for a plain link', async () => {
    await opens({ venueLoginFlag: false });
    expect(asked()).toEqual(PLAIN_LINK);
  });

  test('a plain load on the device that signed the venue up still asks for a venue link', async () => {
    rememberVenueIntent();
    await opens({ venueLoginFlag: false });
    expect(asked()).toEqual(VENUE_LINK);
  });

  test('the effect runs again when the venue flag changes, and still sends once a page load', () => {
    expect(APP).toMatch(/\n {2}\}, \[authUser, venueLoginFlag\]\);/);
    expect(EFFECT).toMatch(/if \(deadLinkResentRef\.current\) return;/);
  });
});

describe('Send the link from the confirm sheet', () => {
  // The handler as written (emailConfirmUpFront.test.js lifts it the same way).
  const HANDLER = (() => {
    const open = 'const resendVerification = useCallback(';
    const start = APP.indexOf(open);
    const end = APP.indexOf(', [verifyCooldown, verifyRefused, patchSessionUser, showToast]);', start);
    if (start === -1 || end === -1) throw new Error('lift: resendVerification moved');
    return APP.slice(start + open.length, end);
  })();

  const taps = (venueScreenUp) => new Function(
    'verifyCooldown', 'verifyRefused', 'setVerifyNote', 'setVerifyCooldown', 'setVerifyRefused', 'setVerifyLinkSent', 'resendVerificationEmail', 'userMessage',
    'patchSessionUser', 'setVerifyPrompt', 'showToast', 'venueScreenUpRef', 'hasVenueIntent',
    `return (${HANDLER});`,
  )(
    0, false, () => {}, () => {}, () => {}, () => {}, resendVerificationEmail, (e, fallback) => fallback,
    () => {}, () => {}, () => {}, { current: venueScreenUp }, hasVenueIntent,
  )();

  test('over venue onboarding or the dashboard it asks for a venue link, with no intent stored', async () => {
    await taps(true);
    expect(asked()).toEqual(VENUE_LINK);
  });

  test('over any other screen it asks for a plain one', async () => {
    await taps(false);
    expect(asked()).toEqual(PLAIN_LINK);
  });

  test('over any other screen the stored intent still decides', async () => {
    rememberVenueIntent();
    await taps(false);
    expect(asked()).toEqual(VENUE_LINK);
  });

  test('the two venue screens are what counts as up', () => {
    expect(APP).toContain("venueScreenUpRef.current = showVenueOnboarding || currentScreen === 'venueDashboard';");
  });
});
