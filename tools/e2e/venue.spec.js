/* The back half of the core loop, driven through the screen. */
'use strict';

const path = require('path');
const { createRequire } = require('module');
const { test, expect, devices } = require('@playwright/test');
const { newEmail, adultDob, pinToLocalApi, expectToast, failOnPageErrors, randomTag } = require('./helpers');

const WEB_BASE = `http://127.0.0.1:${process.env.E2E_WEB_PORT || 3199}`;

const PHONE = { ...devices['iPhone 13'], baseURL: WEB_BASE, permissions: [] };

// Everything these specs ASSERT on is driven through the UI.
const backendRequire = createRequire(path.join(__dirname, '..', '..', 'backend', 'package.json'));
const { Client } = backendRequire('pg');
const PG_PORT = Number(process.env.E2E_PG_PORT || 59610);
const DB_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/flock_e2e`;

async function withDb(fn) {
  const client = new Client({ connectionString: DB_URL });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function verifyByHand(email) {
  const rows = await withDb((c) => c.query(
    'UPDATE users SET email_verified = TRUE, verified_email = email WHERE email = $1 RETURNING id',
    [email],
  ).then((r) => r.rows));
  if (!rows[0]) throw new Error(`verifyByHand matched no account for ${email}`);
  return rows[0].id;
}

const PASSWORD = 'E2eTesting!2026';
const FLOCK_NAME = 'Vote Night';

/** Sign up through the real screens, confirm, then sign in. */
async function signUpVerified(page, name) {
  const email = newEmail('venue');
  await page.goto('/app');
  await page.getByRole('button', { name: /create an account/i }).click();
  await page.getByRole('textbox', { name: /^name$/i }).fill(name);
  await page.getByRole('textbox', { name: /email/i }).fill(email);
  await page.getByRole('textbox', { name: /password/i }).first().fill(PASSWORD);
  const dob = page.getByRole('textbox', { name: /birth|date/i }).first();
  if (await dob.count()) await dob.fill(adultDob());
  await page.getByRole('button', { name: /^create account$/i }).click();

  await expect(page.getByRole('heading', { name: /confirm your email/i })).toBeVisible({ timeout: 25_000 });
  const id = await verifyByHand(email);

  await page.getByRole('button', { name: /^sign in$/i }).click();
  await page.getByRole('textbox', { name: /email/i }).fill(email);
  await page.getByRole('textbox', { name: /password/i }).first().fill(PASSWORD);
  await page.getByRole('button', { name: /^sign in$/i }).click();
  await expect(page.getByRole('button', { name: /^start a flock$/i })).toBeVisible({ timeout: 40_000 });
  return { email, id, name };
}

/** A phone, signed in, with the network pinned to the local API. */
async function newSignedInPhone(browser, name, errors) {
  const context = await browser.newContext(PHONE);
  const page = await context.newPage();
  failOnPageErrors(page, errors);
  const offences = pinToLocalApi(page);
  const account = await signUpVerified(page, name);
  return { context, page, account, offences };
}

/** Create a flock through the create screen, inviting the named people. */
async function createFlock(page, inviteeNames, { budget = false } = {}) {
  await page.getByRole('button', { name: /^start a flock$/i }).click();
  await page.getByRole('textbox', { name: /what's the plan/i }).fill(FLOCK_NAME);
  if (budget) await page.getByRole('switch', { name: 'Shared cash pool' }).click();
  for (const who of inviteeNames) {
    await page.getByRole('textbox', { name: /search people by name/i }).fill(who);
    await expect(page.getByRole('button', { name: new RegExp(who) }).first()).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: new RegExp(who) }).first().click();
  }
  await page.getByRole('button', { name: /create flock/i }).click();
  // Creating ends on the guest-link share step; "Not now" goes quietly past it
  // into the flock chat.
  await expect(page.getByRole('heading', { name: `${FLOCK_NAME} is made.`, exact: true }))
    .toBeVisible({ timeout: 40_000 });
  await page.getByRole('button', { name: /^not now$/i }).click();
  await expect(IN_CHAT(page)).toBeVisible({ timeout: 40_000 });
}

const IN_CHAT = (page) => page.getByRole('button', { name: 'More to send' });

/** Accept the invite from where the product actually puts it, the Messages tab. */
async function acceptInvite(page) {
  await page.reload();
  await page.getByRole('button', { name: /^Messages(,|$)/ }).click();
  await page.getByRole('button', { name: /accept invite/i }).click({ timeout: 40_000 });
  await expect(page.getByRole('button', { name: 'Open the plan' })).toContainText(FLOCK_NAME, { timeout: 25_000 });
  await expect(IN_CHAT(page)).toBeVisible({ timeout: 25_000 });
}

/** Open the flock chat from wherever we are. */
async function openFlock(page) {
  if (await IN_CHAT(page).count()) return;
  await page.getByRole('button', { name: /^Messages(,|$)/ }).click();
  await page.getByRole('button', { name: new RegExp(FLOCK_NAME) }).first().click();
  await expect(IN_CHAT(page)).toBeVisible({ timeout: 25_000 });
}

/** Leave the flock and come back. */
async function reenterFlock(page) {
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('button', { name: /^Messages(,|$)/ }).click();
  await page.getByRole('button', { name: new RegExp(FLOCK_NAME) }).first().click();
  await expect(IN_CHAT(page)).toBeVisible({ timeout: 25_000 });
}

/** The vote panel is a tile in the composer's plus sheet. */
async function openVotePanel(page) {
  await IN_CHAT(page).click();
  await page.getByRole('button', { name: 'Vote on a venue' }).click();
  await expect(page.getByRole('heading', { name: /vote for a venue/i })).toBeVisible({ timeout: 20_000 });
}

/** Everything else about the budget has to be testable regardless. */
async function openCashPool(page) {
  await IN_CHAT(page).click();
  // "Group cash pool" on the old header rail, "Cash pool" on the tile.
  await page.getByRole('button', { name: 'Cash pool', exact: true }).click();
  await expect(sheet(page)).toBeVisible({ timeout: 20_000 });
}

function sheet(page) {
  return page.locator('.modal-content').last();
}

/** Tap a venue row without hitting the Confirm button nested at its right end. */
async function tapVenueRow(page, venue) {
  await sheet(page).getByRole('button', { name: new RegExp(`^${venue}`) }).first()
    .click({ position: { x: 60, y: 25 } });
}

/** Give the suggester's newest flock a venue, plus one venue they already suggested. */
async function seedVenuesOnLatestFlock(suggesterName) {
  return withDb(async (c) => {
    const suggester = (await c.query('SELECT id FROM users WHERE name = $1', [suggesterName])).rows[0].id;
    const flockId = (await c.query(
      'SELECT flock_id AS id FROM flock_members WHERE user_id = $1 ORDER BY flock_id DESC LIMIT 1',
      [suggester],
    )).rows[0].id;
    await c.query(
      "UPDATE flocks SET venue_name = 'The Wren Room', venue_address = '12 Aviary Lane' WHERE id = $1",
      [flockId],
    );
    await c.query(
      "INSERT INTO venue_votes (flock_id, user_id, venue_name) VALUES ($1, $2, 'Corvid Coffee')",
      [flockId, suggester],
    );
    return flockId;
  });
}

function tag() {
  return randomTag(5);
}


test('Discover explains a refused location instead of pretending to know where you are', async ({ browser }) => {
  test.setTimeout(150_000);
  const errors = [];
  const me = await newSignedInPhone(browser, 'Wren Denied', errors);

  await me.page.getByRole('button', { name: 'Discover', exact: true }).click();

  // Geolocation is denied in the config, so this is the path a real person who
  // taps "Don't allow" takes. It has to be said on the screen.
  await expect(me.page.getByText(/location is off/i).first()).toBeVisible({ timeout: 25_000 });

  await expect(me.page.locator('body')).not.toContainText(/bethlehem/i);
  const saved = await me.page.evaluate(() => [
    localStorage.getItem('flock_user_lat'),
    localStorage.getItem('flock_user_lng'),
  ]);
  expect(saved).toEqual([null, null]);

  expect(errors).toEqual([]);
  expect(me.offences).toEqual([]);
  await me.context.close();
});

test('with Location services off, Discover says so and nothing asks the device anyway', async ({ browser }) => {
  test.setTimeout(150_000);
  const errors = [];
  const context = await browser.newContext(PHONE);

  // Record every geolocation ask before any app code runs.
  await context.addInitScript(() => {
    window.__geoAsks = [];
    const geo = navigator.geolocation;
    if (!geo) return;
    const get = geo.getCurrentPosition.bind(geo);
    geo.getCurrentPosition = function (...args) { window.__geoAsks.push('getCurrentPosition'); return get(...args); };
    const watch = geo.watchPosition.bind(geo);
    geo.watchPosition = function (...args) { window.__geoAsks.push('watchPosition'); return watch(...args); };
  });

  const page = await context.newPage();
  failOnPageErrors(page, errors);
  await signUpVerified(page, 'Wren Switch');

  await page.getByRole('button', { name: 'You', exact: true }).click();
  const toggle = page.getByRole('switch', { name: 'Location services' });
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByText(/location is turned off/i)).toBeVisible();

  // Turning the switch off must not itself ask.
  expect(await page.evaluate(() => window.__geoAsks)).toEqual([]);

  await page.getByRole('button', { name: 'Discover', exact: true }).click();

  // The screen the setting governs says what the setting did, and offers the
  // way back rather than sending the person to Settings to find the row again.
  await expect(page.getByText(/location services are off/i)).toBeVisible({ timeout: 25_000 });
  await expect(page.getByRole('button', { name: /^continue$/i })).toBeVisible();

  // On a phone each of these calls raises an OS permission prompt, which is the exact
  // thing the person just declined.
  await page.waitForTimeout(5000);
  expect(await page.evaluate(() => window.__geoAsks)).toEqual([]);

  expect(errors).toEqual([]);
  await context.close();
});

test('tapping Continue when the device refuses still leaves a sentence on the screen', async ({ browser }) => {
  test.setTimeout(150_000);
  const errors = [];
  const me = await newSignedInPhone(browser, 'Wren Recover', errors);
  const { page } = me;

  await page.getByRole('button', { name: 'You', exact: true }).click();
  await page.getByRole('switch', { name: 'Location services' }).click();
  await page.getByRole('button', { name: 'Discover', exact: true }).click();
  await expect(page.getByText(/location services are off/i)).toBeVisible({ timeout: 25_000 });

  await page.getByRole('button', { name: /^continue$/i }).click();

  // The device permission is denied, so switching the setting back on cannot give the app
  // a location.
  await expect(page.getByText(/location (services are|is) off/i).first())
    .toBeVisible({ timeout: 20_000 });

  expect(errors).toEqual([]);
  await me.context.close();
});

test('a venue search that fails says so in words a person can act on, and invents nothing', async ({ browser }) => {
  test.setTimeout(150_000);
  const errors = [];
  const me = await newSignedInPhone(browser, 'Wren Search', errors);
  const { page } = me;

  await page.getByRole('button', { name: 'Discover', exact: true }).click();
  await page.getByRole('textbox', { name: /search venues/i }).fill('pizza');

  // Something has to appear. A search that fails silently, or spins forever,
  // is half of what this file exists to catch.
  const failure = page.getByRole('alert').first();
  await expect(failure).toBeVisible({ timeout: 30_000 });

  // The other half. Eight hardcoded bars with invented ratings and place ids
  // of seed_1 through seed_8 used to be swapped in on exactly this path.
  await expect(page.getByRole('button', { name: /see all results/i })).toHaveCount(0);

  // And it must not be the server's internal wording either.
  const said = (await failure.innerText()).trim();
  expect(said, 'the failure copy shown to the user').not.toMatch(/api key|api_key|not configured/i);

  expect(errors).toEqual([]);
  expect(me.offences).toEqual([]);
  await me.context.close();
});


test('the last route to a venue is not a blank panel', async ({ browser }) => {
  test.setTimeout(300_000);
  const errors = [];
  const t = tag();
  const alpha = await newSignedInPhone(browser, `Alpha ${t}`, errors);
  const bravo = await newSignedInPhone(browser, `Bravo ${t}`, errors);
  const charlie = await newSignedInPhone(browser, `Charlie ${t}`, errors);

  await createFlock(alpha.page, [`Bravo ${t}`, `Charlie ${t}`]);
  await openVotePanel(alpha.page);

  // Nothing to vote on, which is honest and correct with search down.
  await expect(sheet(alpha.page).getByText(/no votes yet/i)).toBeVisible();

  // The one action the panel still offers.
  await sheet(alpha.page).getByRole('button', { name: /share a venue to chat/i }).click();
  await expect(alpha.page.getByRole('heading', { name: /share a venue/i })).toBeVisible({ timeout: 20_000 });

  // A sheet that says "Pick one below" and then lists nothing, with no reason given and
  // no way forward, IS the blank panel.
  const share = sheet(alpha.page);
  const controls = await share.getByRole('button').count();
  const text = await share.innerText();
  const explains = /not answering|not responding|cannot|can't|unavailable|try again|no venue/i.test(text);
  expect(
    controls > 1 || explains,
    `The share sheet offered no venue and no explanation. It said: ${JSON.stringify(text)}`,
  ).toBe(true);

  expect(errors).toEqual([]);
  for (const p of [alpha, bravo, charlie]) await p.context.close();
});


test('a vote can be cast, moved and taken back, and every surface agrees', async ({ browser }) => {
  test.setTimeout(420_000);
  const errors = [];
  const t = tag();
  const alpha = await newSignedInPhone(browser, `Alpha ${t}`, errors);
  const bravo = await newSignedInPhone(browser, `Bravo ${t}`, errors);
  const charlie = await newSignedInPhone(browser, `Charlie ${t}`, errors);

  await createFlock(alpha.page, [`Bravo ${t}`, `Charlie ${t}`]);
  await acceptInvite(bravo.page);
  await acceptInvite(charlie.page);
  await seedVenuesOnLatestFlock(`Charlie ${t}`);

  await alpha.page.reload();
  await openFlock(alpha.page);
  await openVotePanel(alpha.page);
  await expect(sheet(alpha.page).getByText(/^1 vote cast/)).toBeVisible({ timeout: 20_000 });

  // CAST. Tapping the flock's own venue is a vote for it.
  await tapVenueRow(alpha.page, 'The Wren Room');
  await expect(sheet(alpha.page).getByText(/you voted for The Wren Room/i)).toBeVisible({ timeout: 20_000 });
  await expect(sheet(alpha.page).getByText(/^2 votes cast/)).toBeVisible();

  // MOVE. One vote per person, so this has to leave the first venue behind.
  await tapVenueRow(alpha.page, 'Corvid Coffee');
  await expect(sheet(alpha.page).getByText(/you voted for Corvid Coffee/i)).toBeVisible({ timeout: 20_000 });
  await expect(sheet(alpha.page).getByText(/^2 votes cast/)).toBeVisible();
  await expect(sheet(alpha.page).getByRole('button', { name: /^The Wren Room/ })).toContainText(/no votes yet/i);

  // The other person sees it.
  await openFlock(bravo.page);
  await openVotePanel(bravo.page);
  await expect(sheet(bravo.page).getByRole('button', { name: /^Corvid Coffee/ })).toContainText(`Alpha ${t}`);
  await expect(sheet(bravo.page).getByText(/^2 votes cast/)).toBeVisible();
  // Bravo has cast nothing, so nothing on Bravo's screen may claim otherwise.
  await expect(sheet(bravo.page).getByText(/you voted for/i)).toHaveCount(0);

  // The second surface that shows tallies, which is the flock detail screen.
  await sheet(alpha.page).getByRole('button', { name: /^close$/i }).click();
  await alpha.page.getByRole('button', { name: 'Back', exact: true }).click();
  await alpha.page.getByRole('button', { name: 'Nest', exact: true }).click();
  await alpha.page.getByRole('button', { name: new RegExp(FLOCK_NAME) }).first().click();
  await expect(alpha.page.getByText(/venue votes/i)).toBeVisible({ timeout: 25_000 });
  await expect(alpha.page.getByRole('button', { name: /^Corvid Coffee/ })).toContainText('2');

  // WITHDRAW, back in the panel.
  await alpha.page.getByRole('button', { name: /open chat/i }).click();
  await openVotePanel(alpha.page);
  await tapVenueRow(alpha.page, 'Corvid Coffee');
  await expect(sheet(alpha.page).getByText(/^1 vote cast/)).toBeVisible({ timeout: 20_000 });
  await expect(sheet(alpha.page).getByText(/you voted for/i)).toHaveCount(0);

  // And taking it back reaches the other person too, rather than living only
  // in the browser that did it.
  await sheet(bravo.page).getByRole('button', { name: /^close$/i }).click();
  await reenterFlock(bravo.page);
  await openVotePanel(bravo.page);
  await expect(sheet(bravo.page).getByText(/^1 vote cast/)).toBeVisible({ timeout: 20_000 });
  await expect(sheet(bravo.page).getByRole('button', { name: /^Corvid Coffee/ })).not.toContainText(`Alpha ${t}`);

  expect(errors).toEqual([]);
  for (const p of [alpha, bravo, charlie]) await p.context.close();
});

// This stack has no venue search, so one place is answered here, for its own name only.
const ROOKERY = {
  place_id: 'ChIJrookeryCoffeeTest01',
  name: 'Rookery Coffee',
  formatted_address: '5 Rookery Row, Bethlehem, PA 18015',
  rating: 4.4,
  price_level: 2,
  types: ['cafe'],
  photos: [],
  photo_url: null,
  location: { latitude: 40.6152, longitude: -75.3701 },
};
async function answerVenueSearch(page) {
  const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route((url) => url.pathname === '/api/venues/search', (route) => {
    const asked = new URL(route.request().url()).searchParams.get('query') || '';
    return json(route, { venues: /rookery/i.test(asked) ? [ROOKERY] : [] });
  });
  await page.route((url) => url.pathname === '/api/venues/details', (route) => json(route, { venue: ROOKERY }));
  await page.route((url) => url.pathname.startsWith('/api/crowd/'), (route) => json(route, { error: 'No crowd data for this venue' }, 404));
}

async function pickRookery(page, button) {
  await expect(page.getByText('Tap venue to select')).toBeVisible({ timeout: 20_000 });
  await page.getByRole('textbox', { name: /search venues/i }).fill('rookery');
  await page.getByRole('button', { name: /^Rookery Coffee/ }).first().click({ timeout: 20_000 });
  await page.getByRole('button', { name: button, exact: true }).click({ timeout: 20_000 });
  await expect(IN_CHAT(page)).toBeVisible({ timeout: 25_000 });
}

test('a place a guest finds on Discover is suggested with their vote, and one the host finds is the venue', async ({ browser }) => {
  test.setTimeout(420_000);
  const errors = [];
  const t = tag();
  const alpha = await newSignedInPhone(browser, `Alpha ${t}`, errors);
  const bravo = await newSignedInPhone(browser, `Bravo ${t}`, errors);
  const charlie = await newSignedInPhone(browser, `Charlie ${t}`, errors);
  await createFlock(alpha.page, [`Bravo ${t}`, `Charlie ${t}`]);
  await acceptInvite(bravo.page);
  const plan = () => withDb(async (c) => {
    const { rows: [flock] } = await c.query('SELECT id, venue_name, venue_id FROM flocks WHERE creator_id = $1 ORDER BY id DESC LIMIT 1', [alpha.account.id]);
    const cards = await c.query("SELECT venue_data FROM messages WHERE flock_id = $1 AND message_type = 'venue_card'", [flock.id]);
    const votes = await c.query('SELECT user_id, venue_name FROM venue_votes WHERE flock_id = $1', [flock.id]);
    return { venue: flock.venue_name, venueId: flock.venue_id, cards: cards.rows.map((r) => r.venue_data), votes: votes.rows };
  });

  // The guest. The panel has nothing to offer, so it sends them to Discover.
  await answerVenueSearch(bravo.page);
  await openVotePanel(bravo.page);
  await sheet(bravo.page).getByRole('button', { name: /browse venues on discover/i }).click();
  await pickRookery(bravo.page, 'Suggest to flock');
  await expectToast(bravo.page, /Rookery Coffee is on the table, with your vote\./);

  await expect.poll(async () => (await plan()).votes, { timeout: 20_000 })
    .toEqual([{ user_id: bravo.account.id, venue_name: 'Rookery Coffee' }]);
  const suggested = await plan();
  expect(suggested.venueId).toBeNull();
  expect(suggested.cards).toHaveLength(1);
  expect(suggested.cards[0]).toMatchObject({ place_id: ROOKERY.place_id, latitude: 40.6152, longitude: -75.3701 });

  // The host hears it without doing anything, then picks the same place from the plan.
  await expect(alpha.page.getByText('Rookery Coffee').first()).toBeVisible({ timeout: 25_000 });
  await answerVenueSearch(alpha.page);
  await alpha.page.getByRole('button', { name: 'Open the plan' }).click();
  await alpha.page.getByRole('button', { name: /^pick a venue$/i }).click({ timeout: 20_000 });
  await pickRookery(alpha.page, 'Add to Flock');
  await expect.poll(async () => (await plan()).venueId, { timeout: 20_000 }).toBe(ROOKERY.place_id);

  expect(errors).toEqual([]);
  for (const p of [alpha, bravo, charlie]) {
    expect(p.offences).toEqual([]);
    await p.context.close();
  }
});


test('the home screen stops asking for a vote once you have cast one', async ({ browser }) => {
  test.setTimeout(360_000);
  const errors = [];
  const t = tag();
  const alpha = await newSignedInPhone(browser, `Alpha ${t}`, errors);
  const bravo = await newSignedInPhone(browser, `Bravo ${t}`, errors);
  const charlie = await newSignedInPhone(browser, `Charlie ${t}`, errors);

  await createFlock(alpha.page, [`Bravo ${t}`, `Charlie ${t}`]);
  await acceptInvite(bravo.page);
  await acceptInvite(charlie.page);
  await seedVenuesOnLatestFlock(`Charlie ${t}`);

  await alpha.page.reload();
  await openFlock(alpha.page);
  await openVotePanel(alpha.page);
  await tapVenueRow(alpha.page, 'Corvid Coffee');
  await expect(sheet(alpha.page).getByText(/you voted for Corvid Coffee/i)).toBeVisible({ timeout: 20_000 });

  await sheet(alpha.page).getByRole('button', { name: /^close$/i }).click();
  await alpha.page.getByRole('button', { name: 'Back', exact: true }).click();
  await alpha.page.getByRole('button', { name: 'Nest', exact: true }).click();
  await expect(alpha.page.getByRole('button', { name: new RegExp(FLOCK_NAME) }).first())
    .toBeVisible({ timeout: 25_000 });

  // The card that pulls you into a flock is the first thing on the home screen and it is
  // addressed to YOU.
  await expect(alpha.page.getByText(/needs your vote/i)).toHaveCount(0);

  expect(errors).toEqual([]);
  for (const p of [alpha, bravo, charlie]) await p.context.close();
});


/* The three amounts are chosen so the published number equals none of them. */
const AMOUNT_ALPHA = 413.37;
const AMOUNT_BRAVO = 277.11;
const AMOUNT_CHARLIE = 529.53;
const EXPECTED_BAND = 270;

async function submitBudget(page, amount) {
  await openCashPool(page);
  const pool = sheet(page);
  await expect(pool.getByText(/what's your budget tonight/i)).toBeVisible({ timeout: 20_000 });
  const field = pool.getByRole('spinbutton', { name: /amount/i });
  await field.fill(String(amount));
  await page.waitForTimeout(600);
  const posted = page.waitForResponse(
    (r) => /\/api\/budget\/\d+\/submit/.test(r.url()) && r.request().method() === 'POST',
    { timeout: 30_000 },
  );
  // Both watches are armed BEFORE the tap.
  const said = expect(page.getByText(/budget submitted|budget set/i).first())
    .toBeVisible({ timeout: 30_000 });
  await pool.getByRole('button', { name: /^submit$/i }).click();
  expect((await posted).status(), 'the budget submission').toBe(200);
  await said;
  // And the form is gone, rather than sitting there still asking.
  await expect(page.getByText(/what's your budget tonight/i)).toHaveCount(0, { timeout: 20_000 });
}

/** Record every response body and every socket frame this page receives. */
function recordInbound(page) {
  const seen = [];
  page.on('response', async (res) => {
    if (!res.url().includes('/api/')) return;
    let body = '';
    try { body = await res.text(); } catch { return; }
    seen.push({ where: res.url().replace(/^https?:\/\/[^/]+/, ''), body });
  });
  page.on('websocket', (ws) => {
    ws.on('framereceived', (frame) => seen.push({ where: 'socket', body: String(frame.payload) }));
  });
  return seen;
}

test('the group budget is one band everyone shares, and nobody else ever sees your number', async ({ browser }) => {
  test.setTimeout(420_000);
  const errors = [];
  const t = tag();
  const alpha = await newSignedInPhone(browser, `Alpha ${t}`, errors);
  const bravo = await newSignedInPhone(browser, `Bravo ${t}`, errors);
  const charlie = await newSignedInPhone(browser, `Charlie ${t}`, errors);

  await createFlock(alpha.page, [`Bravo ${t}`, `Charlie ${t}`], { budget: true });
  await acceptInvite(bravo.page);
  await acceptInvite(charlie.page);

  // Reopen the app for the two who joined by invite.
  await bravo.page.reload();
  await charlie.page.reload();

  // Watch Bravo's wire from the moment Bravo walks into the flock.
  const bravoSaw = recordInbound(bravo.page);
  await openFlock(bravo.page);
  await openFlock(charlie.page);
  await openFlock(alpha.page);

  await submitBudget(alpha.page, AMOUNT_ALPHA);
  await submitBudget(bravo.page, AMOUNT_BRAVO);
  await submitBudget(charlie.page, AMOUNT_CHARLIE);

  // One number, the same one, for everyone.
  for (const p of [alpha, bravo, charlie]) {
    await reenterFlock(p.page);
    await openCashPool(p.page);
    await expect(sheet(p.page).getByText(new RegExp(`up to \\$${EXPECTED_BAND} per person`, 'i')))
      .toBeVisible({ timeout: 25_000 });
  }

  // Bravo's browser may know Bravo's own amount and the published band.
  const forbidden = [AMOUNT_ALPHA, AMOUNT_CHARLIE].map(String);
  const leaks = bravoSaw.filter((e) => forbidden.some((n) => e.body.includes(n)));
  expect(leaks.map((l) => `${l.where}: ${l.body.slice(0, 300)}`)).toEqual([]);

  // And the budget payloads carry nothing but the aggregate plus the caller's own answer.
  const allowed = new Set([
    'budgetEnabled', 'budgetContext', 'budgetLocked', 'ceiling', 'submissionCount',
    'totalMembers', 'memberCount', 'isReady', 'skipCount', 'userSubmitted', 'userAmount', 'userSkipped',
    'submitted', 'error',
  ]);
  const budgetPayloads = bravoSaw.filter((e) => e.where.includes('/api/budget/'));
  expect(budgetPayloads.length).toBeGreaterThan(0);
  for (const payload of budgetPayloads) {
    const json = JSON.parse(payload.body);
    for (const key of Object.keys(json)) {
      expect(allowed.has(key), `unexpected budget field ${key} in ${payload.where}`).toBe(true);
    }
    if (json.userAmount != null) expect(json.userAmount).toBe(AMOUNT_BRAVO);
  }

  expect(errors).toEqual([]);
  for (const p of [alpha, bravo, charlie]) await p.context.close();
});

test('someone who just accepted an invite can set the budget they were invited to', async ({ browser }) => {
  test.setTimeout(360_000);
  const errors = [];
  const t = tag();
  const alpha = await newSignedInPhone(browser, `Alpha ${t}`, errors);
  const bravo = await newSignedInPhone(browser, `Bravo ${t}`, errors);
  const charlie = await newSignedInPhone(browser, `Charlie ${t}`, errors);

  await createFlock(alpha.page, [`Bravo ${t}`, `Charlie ${t}`], { budget: true });
  await acceptInvite(bravo.page);
  await openFlock(bravo.page);

  await expect(bravo.page.getByRole('button', { name: 'Open group cash pool' }))
    .toBeVisible({ timeout: 25_000 });

  // And the sheet behind it has to be the budget.
  await openCashPool(bravo.page);
  await expect(sheet(bravo.page).getByText(/what's your budget tonight/i))
    .toBeVisible({ timeout: 25_000 });

  expect(errors).toEqual([]);
  for (const p of [alpha, bravo, charlie]) await p.context.close();
});


test('only the host can lock the plan in, and locking it changes what everyone sees', async ({ browser }) => {
  test.setTimeout(420_000);
  const errors = [];
  const t = tag();
  const alpha = await newSignedInPhone(browser, `Alpha ${t}`, errors);
  const bravo = await newSignedInPhone(browser, `Bravo ${t}`, errors);
  const charlie = await newSignedInPhone(browser, `Charlie ${t}`, errors);

  await createFlock(alpha.page, [`Bravo ${t}`, `Charlie ${t}`]);
  await acceptInvite(bravo.page);
  await acceptInvite(charlie.page);
  await seedVenuesOnLatestFlock(`Charlie ${t}`);

  await alpha.page.reload();
  await bravo.page.reload();

  const openDetail = async (page) => {
    await page.getByRole('button', { name: 'Nest', exact: true }).click();
    await page.getByRole('button', { name: new RegExp(FLOCK_NAME) }).first().click();
    // The header badge is the one place the plan screen says its status.
    await expect(page.getByText(/^(planning|locked in)$/i).first()).toBeVisible({ timeout: 30_000 });
  };
  await openDetail(alpha.page);
  await openDetail(bravo.page);

  // A member who did not create the flock cannot lock it. PUT /api/flocks/:id
  // answers 403, so offering the control would be a lie.
  await expect(bravo.page.getByRole('button', { name: /^lock it in$/i })).toHaveCount(0);
  await expect(bravo.page.getByText('Planning', { exact: true })).toBeVisible();

  // The host can, and is told what it does before tapping it.
  await alpha.page.getByRole('button', { name: /^lock it in$/i }).click();

  await expect(alpha.page.getByText(/locked in\. everyone in the flock has been told/i))
    .toBeVisible({ timeout: 30_000 });
  // for days, so with tomorrow's time still ahead the slider stays hidden, and that
  // absence is the behaviour worth defending.
  await expect(alpha.page.getByText(/slide to mark done/i)).toHaveCount(0);

  // And the other person's screen agrees the next time they open the app.
  await bravo.page.reload();
  await openDetail(bravo.page);
  await expect(bravo.page.getByText('Planning', { exact: true })).toHaveCount(0);
  await expect(bravo.page.getByText('Locked in', { exact: true })).toBeVisible();

  expect(errors).toEqual([]);
  for (const p of [alpha, bravo, charlie]) await p.context.close();
});
