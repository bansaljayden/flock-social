const api = require('../services/api');

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (h) => (h.toLowerCase() === 'content-type' ? 'application/json' : null) },
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  };
}
const respondWith = (status, body) => {
  global.fetch = jest.fn(() => Promise.resolve(jsonResponse(status, body)));
};
async function failureOf(run) {
  try { await run(); } catch (err) { return err; }
  throw new Error('the call did not fail');
}

let realWarn;
beforeEach(() => {
  window.localStorage.clear();
  realWarn = console.warn;
  console.warn = () => {};
});
afterEach(() => { console.warn = realWarn; });

test('a 5xx "Failed to ..." or "Internal server error" never reaches the screen, and the caller\'s copy wins', async () => {
  for (const internal of ['Failed to get flocks', 'Internal server error', 'Server error']) {
    respondWith(500, { error: internal });
    const err = await failureOf(() => api.voteForVenue(7, 'Bar'));
    expect(err.message).not.toContain(internal);
    expect(err.userFacing).toBe(false);
    expect(api.userMessage(err, 'Your vote did not go through.')).toBe('Your vote did not go through.');
  }
});

test('a route an older build still calls reads as an update, not a 404', async () => {
  respondWith(404, { error: 'Route not found' });
  const err = await failureOf(() => api.voteForVenue(7, 'Bar'));
  expect(err.message).toBe('This part of Flock needs an update. Update the app and try again.');
  expect(api.userMessage(err, 'fallback')).toBe(err.message);
});

test("express-validator's bare default is replaced, and a caller's copy beats it", async () => {
  respondWith(400, { errors: [{ msg: 'Invalid value' }] });
  const err = await failureOf(() => api.voteForVenue(7, 'Bar'));
  expect(err.message).toBe("That didn't look right. Check it and try again.");
  expect(api.userMessage(err, 'That venue name is too long.')).toBe('That venue name is too long.');
});

test('a sentence the server wrote for people is kept', async () => {
  respondWith(409, { error: 'Voting has closed for this plan.' });
  const err = await failureOf(() => api.voteForVenue(7, 'Bar'));
  expect(err.userFacing).toBe(true);
  expect(api.userMessage(err, 'fallback')).toBe('Voting has closed for this plan.');
});

test('a TypeError or a native plugin message is kept off the screen', () => {
  expect(api.userMessage(new TypeError("undefined is not an object (evaluating 'a.b')"), 'Try again.')).toBe('Try again.');
  expect(api.userMessage(new Error('The operation couldn\u2019t be completed. (AuthorizationError error 1000.)'), 'Apple sign-in did not finish.'))
    .toBe('Apple sign-in did not finish.');
  expect(api.userMessage(null, 'Try again.')).toBe('Try again.');
});

test("the client's own network sentences are display copy", async () => {
  global.fetch = jest.fn(() => Promise.reject(new TypeError('Failed to fetch')));
  const err = await failureOf(() => api.voteForVenue(7, 'Bar'));
  expect(err.isNetworkError).toBe(true);
  expect(api.userMessage(err, 'fallback')).toBe(err.message);
  expect(err.message).not.toMatch(/Failed to fetch/);
});

test("no screen prints an error's own text: every catch that shows one goes through userMessage", () => {
  const fs = require('fs');
  const path = require('path');
  const src = path.join(__dirname, '..');
  // These show sentences their own helpers throw on purpose, or are admin pages.
  const OWN_SENTENCES = [
    'components/auth/AppleYearStep.js', 'components/auth/LoginScreen.js', 'components/auth/SignupScreen.js', 'components/auth/VenueLoginScreen.js',
    'components/PaywallSheet.js', 'components/venue/VenueBillingControl.js', 'website/ProPage.js',
    'screens/RevenueScreen.js', 'website/ModerationDashboard.js',
  ];
  const shown = /\b(?:showToast|set[A-Z]\w*)(?:\?\.)?\([^;\n]*?(?:\(?(?:err|e) && )?\b(?:err|e)\??\.message\b/;
  const files = fs.readdirSync(src, { recursive: true }).map((f) => String(f).replace(/\\/g, '/'))
    .filter((f) => f.endsWith('.js') && !f.startsWith('__tests__/') && !f.endsWith('.test.js'));
  const prints = new Map();
  for (const f of files) {
    const lines = fs.readFileSync(path.join(src, f), 'utf8').split(/\r?\n/);
    // A cancelled plan's refusal is the server's, read by its code.
    const hits = lines.map((l, i) => [i + 1, l.trim()])
      .filter(([i, l]) => shown.test(l) && !/PLAN_CANCELLED/.test(lines.slice(Math.max(0, i - 6), i).join(' ')));
    if (hits.length) prints.set(f, hits.map(([i, l]) => `${f}:${i} ${l.slice(0, 120)}`));
  }
  expect([...prints].filter(([f]) => !OWN_SENTENCES.includes(f)).flatMap(([, hits]) => hits)).toEqual([]);
  expect(OWN_SENTENCES.filter((f) => !prints.has(f))).toEqual([]);
  expect(files.length).toBeGreaterThan(150);
});
