/* CHAT: flock threads and direct messages, driven through the screen.
 *
 * Chat is the one part of this product that cannot be tested with one browser.
 * "Did it arrive?" is a question about a second person, and every real defect
 * in here so far has been a half-wired feature: a control whose server side was
 * complete and whose client side never called it, or called it with the wrong
 * shape. So every spec below that says "the other person" really does have a
 * second browser context, with a second account, watching the same thread.
 *
 * WHY THERE IS A DATABASE WRITE IN A UI SUITE.
 * An account cannot start a flock, invite anybody, or send or accept a friend
 * request until its email is confirmed (UNVERIFIED_DENY in
 * backend/middleware/auth.js), and the confirmation link is MAILED. This stack
 * deliberately has no RESEND_API_KEY, so backend/routes/auth.js prints the link
 * to the server's own stdout and nothing else. There is no browser path to it.
 *
 * So `confirmEmail` below runs exactly the UPDATE that clicking the link runs,
 * against the throwaway embedded Postgres, and nothing else. It is signup
 * plumbing, not the thing under test: every assertion in this file is still
 * made against what a person sees on the screen, and every action that a
 * person would take is still taken by clicking and typing.
 *
 * WHAT THIS STACK CANNOT DO, AS OF 2026-08-26.
 * Its embedded Postgres was created with the Windows default encoding,
 * WIN1252, rather than UTF8 (`SHOW server_encoding` says so, and
 * tools/e2e/stack.js calls createDatabase with no encoding). Nothing outside
 * Latin-1 can be stored, so every emoji reaction is a 500 and any message
 * carrying an emoji is refused. Railway's Postgres is UTF8, so this is the
 * harness and not the product. The emoji specs below are left as they are
 * rather than weakened around it: they are what the product has to do, and
 * they say what is wrong the moment anybody runs them.
 *
 * WHY THE CAST IS CACHED ON DISK.
 * Playwright throws the worker process away after a failed test and starts a
 * fresh one, which re-runs beforeAll. This file is meant to have red specs in
 * it, so that would mean signing five accounts up again for every defect it
 * finds, and server.js caps socket handshakes at 10 a minute per IP. The cast
 * file lets a restarted worker sign the same people back in instead. It is a
 * convenience only: if anything about it does not work, the setup falls all
 * the way back to fresh signups.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRequire } = require('module');
const { test, expect, devices } = require('@playwright/test');
const { signUp, failOnPageErrors, pinToLocalApi, randomTag } = require('./helpers');

const backendRequire = createRequire(path.join(__dirname, '..', '..', 'backend', 'package.json'));
const { Client } = backendRequire('pg');

const PG_PORT = Number(process.env.E2E_PG_PORT || 59610);
const WEB = `http://127.0.0.1:${process.env.E2E_WEB_PORT || 3199}`;
const PG_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/flock_e2e`;

/** The one UPDATE that clicking a verification link performs. See the header. */
async function confirmEmail(email) {
  const client = new Client({ connectionString: PG_URL });
  await client.connect();
  try {
    const result = await client.query(
      'UPDATE users SET email_verified = TRUE, verified_email = email WHERE LOWER(email) = LOWER($1) RETURNING id',
      [email]
    );
    if (result.rowCount !== 1) throw new Error(`no account to confirm for ${email}`);
    return result.rows[0].id;
  } finally {
    await client.end();
  }
}

/** A phone, because that is what Flock is. browser.newContext() inherits none
 *  of the config's `use` block, so the second person has to be handed the same
 *  device, the same base URL and the same denied permissions explicitly. */
async function openPhone(browser) {
  return browser.newContext({ ...devices['iPhone 13'], baseURL: WEB, permissions: [] });
}

// The password helpers.js signs everybody up with.
const PASSWORD = 'E2eTesting!2026';
const CAST_FILE = path.join(os.tmpdir(), 'flock-e2e-chat-cast.json');
const CAST_MAX_AGE_MS = 45 * 60 * 1000;

function readCast(key) {
  try {
    const entry = JSON.parse(fs.readFileSync(CAST_FILE, 'utf8'))[key];
    if (entry && Date.now() - entry.at < CAST_MAX_AGE_MS) return entry;
  } catch { /* first run, or a file from a stack that no longer exists */ }
  return null;
}

function writeCast(key, value) {
  let all = {};
  try { all = JSON.parse(fs.readFileSync(CAST_FILE, 'utf8')); } catch { /* first run */ }
  all[key] = { ...value, at: Date.now() };
  try { fs.writeFileSync(CAST_FILE, JSON.stringify(all)); } catch { /* not worth failing over */ }
}

/**
 * Count this page's live connection.
 *
 * Real-time delivery is what most of this file is about, so a spec that fails
 * because the socket never opened has to be able to say so instead of blaming
 * the feature. Attached before the first navigation, because the handshake
 * happens the moment a session exists.
 */
function trackLiveConnection(page) {
  const live = { open: 0, complaints: [] };
  page.on('websocket', (ws) => {
    if (!ws.url().includes('/socket.io/')) return;
    live.open += 1;
    ws.on('close', () => { live.open -= 1; });
  });
  // services/socket.js console.warns every refusal, and the refusal worth
  // recognising here is the server's own connection ceiling: server.js caps
  // socket handshakes at 10 per minute per IP and does NOT disable that in
  // development, so several browsers on one address starve each other.
  page.on('console', (msg) => {
    const text = msg.text();
    if (/socket (connection )?error/i.test(text)) live.complaints.push(text.slice(0, 120));
  });
  return live;
}

/** Wait for this page's live connection. Answers whether it came. */
async function waitForLive(page, live, budgetMs) {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    if (live.open > 0) return true;
    await page.waitForTimeout(500);
  }
  return false;
}

/**
 * Refuse to judge real-time delivery on a page that has no live connection.
 *
 * Setup does NOT insist on one, because server.js caps socket handshakes at 10
 * a minute per IP and does not lift that in development, so several suites on
 * one machine starve each other and a whole run would be lost to it. The specs
 * that do not need a socket still have things to say. The ones that do fail
 * here, saying which of the two it was.
 */
async function requireLive(...people) {
  for (const person of people) {
    if (person.live.open > 0) continue;
    // The connection is missing right this second. Buy the spec enough room to
    // wait for it AND to report the wait, because a real-time spec that goes
    // red on a generic timeout teaches nobody anything. Only reached when
    // there is actually something to wait for.
    test.setTimeout(180_000);
    const came = await waitForLive(person.page, person.live, 60_000);
    if (came) continue;
    throw new Error(
      `${person.name} has no live connection to the server, so this spec cannot tell a broken `
      + `feature from a missing socket. The server refused the handshake: `
      + `${JSON.stringify(person.live.complaints.slice(-2))}`
    );
  }
}

/** A real account, made through the real screens, standing in the app. */
async function newPerson(browser, name, errors, { live: needsLive = true } = {}) {
  const context = await openPhone(browser);
  const page = await context.newPage();
  failOnPageErrors(page, errors);
  const live = trackLiveConnection(page);
  const { email, offences } = await signUp(page, 'chat', name);
  await expect(page.getByRole('heading', { name: /confirm your email/i })).toBeVisible({ timeout: 25_000 });
  await confirmEmail(email);
  await page.goto('/app');
  await expect(page.getByRole('button', { name: /^Messages(,|$)/ })).toBeVisible({ timeout: 25_000 });
  if (needsLive) await waitForLive(page, live, 60_000);
  return { context, page, email, name, offences, live };
}

/**
 * The same person again, on a later worker. Sign in, do not sign up.
 *
 * A sign-in that does not take closes the phone it opened. It used to leave
 * it: the caller only ever closed the people who HAD come back, so the one who
 * had not stayed on the sign-in screen, refused, for the rest of that worker's
 * run, and every later spec on that worker shared its browser with it.
 */
async function returningPerson(browser, person, errors) {
  const context = await openPhone(browser);
  try {
    const page = await context.newPage();
    failOnPageErrors(page, errors);
    const live = trackLiveConnection(page);
    const offences = pinToLocalApi(page);
    await page.goto('/app');
    await page.getByRole('textbox', { name: /email/i }).fill(person.email);
    await page.getByRole('textbox', { name: /password/i }).first().fill(PASSWORD);
    await page.getByRole('button', { name: /^sign in$/i }).click();
    await expect(page.getByRole('button', { name: /^Messages(,|$)/ })).toBeVisible({ timeout: 25_000 });
    await waitForLive(page, live, 60_000);
    return { context, page, ...person, offences, live };
  } catch (err) {
    try { await context.close(); } catch { /* gone */ }
    throw err;
  }
}

/**
 * Are the recorded people accounts in THIS stack's database?
 *
 * The record lives in the temp folder for 45 minutes and every stack starts
 * with an empty database, so a second run inside that time read the first
 * run's people. Each `cast` then spent 25 seconds watching a sign-in that
 * could not work before it gave up and built new ones, once per group of
 * specs per worker. Two full runs half an hour apart took 18 minutes instead
 * of 13 and lost three specs each to their time limits. Asking the database
 * first costs one query.
 */
async function castIsFromThisStack(saved) {
  const emails = (saved.people || []).map((p) => String(p.email || '').toLowerCase());
  if (emails.length === 0) return false;
  const client = new Client({ connectionString: PG_URL });
  await client.connect();
  try {
    const found = await client.query(
      'SELECT COUNT(*)::int AS n FROM users WHERE LOWER(email) = ANY($1::text[])',
      [emails]
    );
    return found.rows[0].n === emails.length;
  } finally {
    await client.end();
  }
}

/**
 * Two people who can talk to each other, however they have to be got.
 * `make` builds them from scratch and records them; a later worker signs the
 * recorded pair back in, and anything at all going wrong with that falls
 * through to building them from scratch again.
 */
async function cast(key, browser, errors, make) {
  const recorded = readCast(key);
  const saved = recorded && await castIsFromThisStack(recorded).catch(() => false) ? recorded : null;
  if (saved) {
    const people = [];
    try {
      for (const person of saved.people) people.push(await returningPerson(browser, person, errors));
      return { people, extra: saved.extra || null };
    } catch {
      // The accounts are in this database (asked above), so this is a sign-in
      // that did not take. Drop whoever did open and make new ones; the one
      // that failed has closed its own phone.
      for (const p of people) { try { await p.context.close(); } catch { /* gone */ } }
    }
  }
  const built = await make();
  writeCast(key, {
    people: built.people.map((p) => ({ email: p.email, name: p.name })),
    extra: built.extra || null,
  });
  return built;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Put someone on the create screen's invite list, by searching for them. */
async function inviteWhileCreating(page, personName) {
  await page.getByRole('textbox', { name: /search people by name/i }).fill(personName);
  await page.getByText(personName, { exact: true }).first().click({ timeout: 20_000 });
  // The chip carries the first name only, and the group label counts them.
  await expect(page.getByText(personName.split(' ')[0], { exact: true })).toBeVisible({ timeout: 10_000 });
}

/**
 * Step out of a full-screen chat thread if the page is sitting inside one.
 *
 * The flock chat and the one-to-one DM thread are full-screen by design: the
 * composer runs along the bottom edge and the only way out is the Back arrow in
 * the header, so neither screen carries the bottom tab bar. A person leaving one
 * conversation to open another taps that arrow first, because there is no
 * "Messages" tab on the screen to tap. openFlockChat and openDmWith both start
 * from the Messages list, so when a previous spec has left the pair inside a
 * thread this puts them back where a person would be before navigating, rather
 * than waiting out the timeout for a tab that is not there.
 */
async function leaveOpenThread(page) {
  if (await page.getByRole('button', { name: /^Messages(,|$)/ }).count()) return;
  const back = page.getByRole('button', { name: 'Back', exact: true }).first();
  if (await back.count()) {
    await back.click();
    await page.getByRole('button', { name: /^Messages(,|$)/ }).first().waitFor({ state: 'visible', timeout: 15_000 });
  }
}

/** Open a flock's chat from the Messages list. */
async function openFlockChat(page, flockName) {
  await leaveOpenThread(page);
  await page.getByRole('button', { name: /^Messages(,|$)/ }).click();
  await page.getByRole('button', { name: new RegExp(escapeRe(flockName)) }).first().click({ timeout: 25_000 });
  await expect(composer(page)).toBeVisible({ timeout: 20_000 });
}

/**
 * Close the app and open it again, and wait until it is live once more.
 *
 * A reload throws the socket away and asks the server for a new handshake,
 * and server.js only grants ten of those a minute per address. Every reload
 * in this file therefore goes through here, so that a spec which reloads
 * cannot leave the NEXT spec waiting on a connection it silently spent.
 */
async function reopenApp(person, budgetMs = 45_000) {
  await person.page.reload();
  await expect(person.page.getByRole('button', { name: /^Messages(,|$)/ })).toBeVisible({ timeout: 25_000 });
  await waitForLive(person.page, person.live, budgetMs);
}

/**
 * The message field, in a flock thread or in a DM.
 *
 * NEITHER OF THE TWO HANDLES THIS FILE USED STILL EXISTS. `#chat-input` and
 * `[data-dm-input]` both went with the chat rebuild: the two composers are one
 * component now (components/chat/ChatInputBar), a controlled <textarea> with no
 * id and no data attribute. App.js records the same discovery from the other
 * side, at setChatInput, where two DOM writes that named those selectors had
 * been guarded no-ops for weeks. A locator that matches nothing does not fail,
 * it waits, so every one of these was a 20 to 25 second timeout on a composer
 * that was on the screen the whole time.
 *
 * What the field does carry is an accessible name saying which conversation it
 * belongs to, and that is the better handle: it is what a screen reader is
 * told, and it cannot be satisfied by the wrong thread's box.
 */
const composer = (page) => page.getByRole('textbox', { name: /^Message / });

/**
 * Press and hold a message, the way a thumb does, to raise its actions.
 *
 * A TAP NO LONGER RAISES A MESSAGE. The rebuilt row opens its actions on a
 * LONG press (components/chat/MessageRow.js, LONG_PRESS_MS = 350) and keeps
 * the tap for the row's own business, so `getByText(said).click()` returns
 * with nothing open and the next line waits out its timeout on a picker
 * nobody asked for.
 *
 * Playwright has no long-press, so this is the gesture spelled out: put the
 * pointer on the row, hold past the threshold, let go. Slower than the 350ms
 * on purpose, because the timer starts on the press and a hold measured to
 * the millisecond is a flake waiting to happen. The row's keyboard door
 * ("Actions for ...'s message") reaches the same menu and would need the row
 * located first; this presses the words, which is what a person does.
 */
async function pressAndHold(page, locator) {
  await locator.hover();
  await page.mouse.down();
  await page.waitForTimeout(600);
  await page.mouse.up();
}

/** Type into the flock composer and press Send. */
async function sendInFlock(page, text) {
  await composer(page).fill(text);
  await page.getByRole('button', { name: 'Send message' }).click();
  // WAIT FOR THE BOX TO CLEAR before handing back, because every caller then
  // asserts on the words it just sent. The screen empties its draft in an
  // effect one commit after App.js drops the has-text flag, so for a moment
  // the sentence is in the stream AND in the composer, and a getByText for it
  // is a strict-mode violation across the two rather than a wait that
  // resolves. The box going quiet is part of a send having finished anyway.
  await expect(composer(page)).toHaveValue('', { timeout: 10_000 });
}

/**
 * Open the one-to-one thread with somebody, from the Messages screen.
 *
 * The name goes into the New Message box with fill(), which sets the whole
 * value in one event. That is setup, and it is deliberate: typing the name a
 * key at a time does not work, which is its own spec below.
 */
async function openDmWith(page, personName) {
  await leaveOpenThread(page);
  await page.getByRole('button', { name: /^Messages(,|$)/ }).click();
  // The thread's own row, whose name STARTS with the avatar initial and the
  // person's name. A plain "contains the name" lookup could also match a plan
  // row whose last line mentions them, and plan rows move whenever a message
  // lands, so the click waited on a row that never held still.
  const row = page.getByRole('button', { name: new RegExp(`^\\s*\\S{0,2}\\s*${escapeRe(personName)}`) }).first();
  if (await row.count()) {
    await row.click();
  } else {
    await page.getByRole('button', { name: 'New message' }).click();
    await page.getByRole('textbox', { name: /search people by name/i }).fill(personName);
    // The search RESULT, inside the New message sheet. The row check above is
    // instant and the Messages list is a lazy screen, so an existing thread
    // can render a moment after that check said "no row". It then sits behind
    // the sheet under the same name (as a heading, and as a row whose name
    // carries the time and last line), and a page-wide lookup found it first
    // and could not click through the sheet. The result rows used to end on a
    // text "›" that told them apart; they draw Icons.chevronRight now, which
    // has no name, so the sheet itself is the scope.
    await page.getByRole('dialog', { name: 'New message' })
      .getByRole('button', { name: new RegExp(`^\\s*\\S{0,2}\\s*${escapeRe(personName)}`) }).first().click({ timeout: 25_000 });
  }
  await expect(composer(page)).toBeVisible({ timeout: 25_000 });
}

// ---------------------------------------------------------------------------
// FLOCK CHAT
//
// The group is built once, in beforeAll. Three accounts, because a flock with
// exactly one invitee is not a flock: the create screen turns it into a direct
// message on purpose, so a two-person flock cannot be made from that screen at
// all. Cy is invited so that Bo has a flock to accept, and is never used again.
//
// NOT serial, deliberately. Serial mode stops the file at the first failure,
// and this suite exists to report every defect in one run rather than the
// first one alphabetically. Each spec below therefore sends its own messages
// and leaves the pair where it found them. The one exception is the empty-room
// spec, which has to run while the room is still empty, so it is declared
// first and the file is run with a single worker.
// ---------------------------------------------------------------------------
test.describe('flock chat, with two people watching it', () => {
  const errors = [];
  let ada;
  let bo;
  let flockName;
  const dialogs = [];

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(300_000);

    const { people, extra } = await cast('flock-chat', browser, errors, async () => {
      const tag = randomTag(5);
      const madeAda = await newPerson(browser, `Ada Zq${tag}`, errors);
      const madeBo = await newPerson(browser, `Bo Zq${tag}`, errors);
      // Cy exists only to make the flock a flock. Nobody ever drives that
      // browser, so it does not need a live connection and does not keep one.
      const madeCy = await newPerson(browser, `Cy Zq${tag}`, errors, { live: false });
      await madeCy.context.close();
      return { people: [madeAda, madeBo], extra: { cyName: madeCy.name } };
    });
    [ada, bo] = people;

    // A brand new flock every run, so the empty-room spec has an empty room.
    flockName = `Zq${randomTag(5)} Night`;

    ada.page.on('dialog', (d) => { dialogs.push(d.message()); d.dismiss().catch(() => {}); });
    bo.page.on('dialog', (d) => { dialogs.push(d.message()); d.dismiss().catch(() => {}); });

    await ada.page.getByRole('button', { name: 'Nest' }).click();
    await ada.page.getByRole('button', { name: /start a flock/i }).first().click();
    await ada.page.locator('#flock-name-input').fill(flockName);
    await inviteWhileCreating(ada.page, bo.name);
    await inviteWhileCreating(ada.page, extra.cyName);
    // Since fca69ed the Who group prints its label and its answer as two
    // texts, the count sitting at the right edge of the label row.
    await expect(ada.page.getByText('2 invited', { exact: true })).toBeVisible();
    await ada.page.getByRole('button', { name: 'Create flock' }).click();
    // CREATING ENDS ON A SHARE STEP, NOT IN THE CHAT, and every spec in this
    // describe was failing in this one line because of it. The guest-link work
    // put "<name> is made. / Now put it where your friends already are" between
    // Create Flock and the thread, because a flock nobody can find is what
    // kills a plan. "Not now" is the quiet way past it and lands in the chat,
    // which is where the rest of this file expects to be.
    await expect(ada.page.getByRole('heading', { name: `${flockName} is made.`, exact: true }))
      .toBeVisible({ timeout: 25_000 });
    await ada.page.getByRole('button', { name: /^not now$/i }).click();
    await expect(composer(ada.page)).toBeVisible({ timeout: 25_000 });

    // Bo takes the invite, through the invite card on the Messages screen.
    // The reload is a fallback, not an assertion: whether an invite appears
    // without one belongs to whoever owns invites, and this file owns what
    // happens after two people are in the same room. It is a fallback rather
    // than the first move because reloading spends Bo's live connection, and
    // the specs below need it.
    await bo.page.getByRole('button', { name: /^Messages(,|$)/ }).click();
    const invite = bo.page.getByText(flockName);
    try {
      await expect(invite).toBeVisible({ timeout: 20_000 });
    } catch {
      await reopenApp(bo, 60_000);
      await bo.page.getByRole('button', { name: /^Messages(,|$)/ }).click();
      await expect(invite).toBeVisible({ timeout: 25_000 });
    }
    await bo.page.getByRole('button', { name: 'Accept invite' }).first().click();
    // ACCEPTING OPENS THE PLAN'S CHAT BY ITSELF, once the full row has been
    // fetched (App.js, openChatAfterJoin). openFlockChat used to follow here,
    // and it raced that: it found the Messages tab still up, and by the time
    // it clicked, the chat had drawn over the tab bar and the click waited on
    // a tab that was gone until the whole hook timed out. So this waits for
    // the chat the join lands in, the same one openFlockChat would have opened.
    await expect(bo.page.getByRole('button', { name: 'Open the plan' }))
      .toContainText(flockName, { timeout: 25_000 });
    await expect(composer(bo.page)).toBeVisible({ timeout: 20_000 });

    // Nothing below can tell a broken feature from a missing socket, so give
    // the pair every chance to have one before the first spec runs.
    await waitForLive(ada.page, ada.live, 120_000);
    await waitForLive(bo.page, bo.live, 120_000);
  });

  test.afterAll(async () => {
    await ada?.context.close();
    await bo?.context.close();
  });

  test('a brand new flock chat says what the room is for instead of showing a blank rectangle', async () => {
    // Ada is standing in the chat she just created and has said nothing in it.
    await expect(ada.page.getByText('Nothing here yet')).toBeVisible();
    await expect(ada.page.getByText(`This is where ${flockName} gets sorted out`, { exact: false })).toBeVisible();
    // Both openers it offers must exist, because an empty room with two dead
    // buttons is worse than an empty room.
    await expect(ada.page.getByRole('button', { name: /invite friends/i }).first()).toBeEnabled();
    await expect(ada.page.getByRole('button', { name: /suggest a place/i })).toBeEnabled();
    expect(errors).toEqual([]);
    expect(ada.offences).toEqual([]);
    expect(bo.offences).toEqual([]);
  });

  test('a message sent in a flock reaches the other person without them reloading', async () => {
    const before = errors.length;
    await requireLive(ada, bo);
    const said = 'first light on the water';

    await sendInFlock(ada.page, said);

    // The whole point. Bo does not reload, does not navigate, does not poll.
    await expect(bo.page.getByText(said)).toBeVisible({ timeout: 20_000 });

    // And Ada's own bubble has to settle. A socket send with no echo flips to
    // "Didn't send. Tap to retry" after eight seconds, which is the failure
    // this assertion exists to catch.
    await expect(ada.page.getByText(said)).toBeVisible();
    await ada.page.waitForTimeout(9_000);
    await expect(ada.page.getByText(/^didn't send$/i)).toHaveCount(0);
    expect(errors.slice(before)).toEqual([]);
  });

  test('the other person sees you typing, and sees it stop', async () => {
    const before = errors.length;
    await requireLive(ada, bo);
    // THE STRIP COLLAPSES NOW, IT DOES NOT SIT AT OPACITY 0. The old slot held
    // 58pt of a phone screen at all times to show something true for a few
    // seconds an hour, and components/chat/TypingRow.js says so in as many
    // words while removing it. So an opacity read of a fixed-height row has
    // nothing to find and answered -1 on every run.
    //
    // What IS still always mounted is the live region, and deliberately: a
    // screen reader only notices text arriving inside a region that was
    // already in the tree, so a region created together with its first
    // sentence is an element insertion VoiceOver routinely says nothing about.
    // That sentence is what a non-sighted person is actually given, so it is
    // the thing to read. null means the region is not mounted at all, which is
    // the regression the component's own comment is guarding against.
    const typingSays = () => ada.page.evaluate(() => {
      const el = document.querySelector('.chat-sr-only[aria-live]');
      return el ? el.textContent.trim() : null;
    });

    expect(await typingSays(), 'the typing live region is not mounted').not.toBeNull();
    expect(await typingSays()).not.toContain('is typing');
    await composer(bo.page).fill('typing this out');
    await expect.poll(typingSays, { timeout: 15_000 }).toContain('is typing');
    // And it names who it is, in the header, rather than leaving the bubble's
    // "Someone" placeholder to speak for a named person.
    await expect(ada.page.getByText(`${bo.name} is typing...`)).toBeVisible();

    // Stops on its own two seconds after the last keystroke: the strip goes
    // quiet on its own, with nobody touching anything.
    await expect.poll(typingSays, { timeout: 15_000 }).not.toContain('is typing');
    await expect(ada.page.getByText('online')).toBeVisible();
    await composer(bo.page).fill('');
    expect(errors.slice(before)).toEqual([]);
  });

  test('a reaction reaches the other person and is still there after a reload', async () => {
    const before = errors.length;
    test.setTimeout(120_000);
    await requireLive(ada, bo);
    const said = 'reaction target one';
    await sendInFlock(ada.page, said);
    await expect(bo.page.getByText(said)).toBeVisible({ timeout: 20_000 });

    // Bo taps Ada's message, then taps a heart in the picker.
    await pressAndHold(bo.page, bo.page.getByText(said));
    await bo.page.getByRole('button', { name: 'React with ❤️' }).click();

    // Bo sees his own reaction, counted once and marked as his.
    await expect(bo.page.getByRole('button', { name: /^❤️ 1 reaction, including you/ })).toBeVisible({ timeout: 15_000 });
    // Ada sees it arrive without reloading. This is the half that could never
    // fire while the send was local-only state.
    await expect(ada.page.getByRole('button', { name: /^❤️ 1 reaction\. Tap to react/ })).toBeVisible({ timeout: 20_000 });

    // And it survives. A reaction that vanishes on reload was never stored.
    await reopenApp(bo);
    await openFlockChat(bo.page, flockName);
    await expect(bo.page.getByRole('button', { name: /^❤️ 1/ })).toBeVisible({ timeout: 20_000 });
    expect(errors.slice(before)).toEqual([]);
  });

  test('after a reload you can still take your own reaction back', async () => {
    const before = errors.length;
    test.setTimeout(120_000);
    await requireLive(ada, bo);
    const said = 'reaction target two';
    await sendInFlock(ada.page, said);
    await expect(bo.page.getByText(said)).toBeVisible({ timeout: 20_000 });

    await pressAndHold(bo.page, bo.page.getByText(said));
    await bo.page.getByRole('button', { name: 'React with 🔥' }).click();
    await expect(bo.page.getByRole('button', { name: /^🔥 1 reaction, including you/ })).toBeVisible({ timeout: 15_000 });

    // Now come back to it the way anybody would: close the app, open it again.
    // The pill has to still know it is yours, because tapping your own pill is
    // the only way the product offers to take a reaction back.
    await reopenApp(bo);
    await openFlockChat(bo.page, flockName);
    const pill = bo.page.getByRole('button', { name: /^🔥 1/ });
    await expect(pill).toBeVisible({ timeout: 20_000 });
    await expect(bo.page.getByRole('button', { name: /^🔥 1 reaction, including you/ })).toBeVisible();

    await pill.click();

    // It goes for Bo, it goes for Ada, and nothing claims it failed to save.
    await expect(bo.page.getByRole('button', { name: /^🔥/ })).toHaveCount(0, { timeout: 15_000 });
    await expect(ada.page.getByRole('button', { name: /^🔥/ })).toHaveCount(0, { timeout: 20_000 });
    await expect(bo.page.getByText(/didn't save/i)).toHaveCount(0);
    expect(errors.slice(before)).toEqual([]);
  });

  test('the Send button is never offered for a message with nothing in it', async () => {
    const before = errors.length;
    const send = ada.page.getByRole('button', { name: 'Send message' });
    const input = composer(ada.page);

    // NOT DISABLED, ABSENT, and that is this test's own claim in its stronger
    // form. The bar keeps one slot at the right end and puts the plus in it
    // until there is something to send: "There is never a disabled send button
    // here" (components/chat/ChatInputBar.js). So there is no disabled Send to
    // find, which a toBeDisabled reads as a missing element rather than as the
    // product being right.
    await input.fill('');
    await expect(send).toHaveCount(0);
    await expect(ada.page.getByRole('button', { name: 'More to send' })).toBeVisible();

    // Spaces are nothing. A button that lights up, takes the tap and does
    // absolutely nothing with it is the dead control DESIGN-STANDARD rule 5 bans.
    await input.fill('     ');
    await expect(send).toHaveCount(0);
    expect(errors.slice(before)).toEqual([]);
  });

  test('text that looks like markup arrives as text, never as markup', async () => {
    const before = errors.length;
    const dialogsBefore = dialogs.length;
    await requireLive(ada, bo);
    const said = `<b>bold</b> <script>alert('xss')</script> 5 < 3 and 4 > 2 &amp; more`;

    await sendInFlock(ada.page, said);

    // What Bo must end up with is the punctuation, rendered literally.
    await expect(bo.page.getByText('5 < 3 and 4 > 2', { exact: false })).toBeVisible({ timeout: 20_000 });
    await expect(bo.page.getByText('&amp; more', { exact: false })).toBeVisible();

    // And what he must NOT end up with is any of it as elements. Read off the
    // bubble itself rather than the page, because the page legitimately holds
    // the app's own script tags and counting those proves nothing.
    // .chat-row-body, not a tag. The bubble stopped being a <p> in the chat
    // rebuild, and a selector on the old tag matched nothing, so this waited
    // out its whole timeout on a message that had arrived correctly.
    const bubble = bo.page.locator('.chat-row-body', { hasText: '5 < 3 and 4 > 2' }).first();
    const html = await bubble.innerHTML();
    expect(html).not.toMatch(/<\s*\/?\s*(script|b|i|img|svg)\b/i);
    // The angle brackets arrived as characters, which is the whole point.
    expect(html).toContain('&lt;');
    expect(dialogs.slice(dialogsBefore)).toEqual([]);
    expect(errors.slice(before)).toEqual([]);
  });

  test('a message with an emoji in it sends like any other message', async () => {
    const before = errors.length;
    // Flock is for people aged 15 to 22. A message with an emoji in it is not
    // an edge case here, it is the median message, and every reaction the
    // product offers is one too.
    await requireLive(ada, bo);
    const said = 'bringing snacks 🔥🎉';

    await sendInFlock(ada.page, said);

    await expect(bo.page.getByText(said)).toBeVisible({ timeout: 25_000 });
    await expect(ada.page.getByText(/didn't send|too long|can't be sent/i)).toHaveCount(0);
    expect(errors.slice(before)).toEqual([]);
  });

  test('a very long message wraps instead of dragging the phone sideways', async () => {
    const before = errors.length;
    // No spaces anywhere, which is the case that used to give the whole thread
    // a horizontal scrollbar. 1200 characters is a long paste, well under the
    // server's 5000 ceiling.
    await requireLive(ada, bo);
    const wall = `wall${'x'.repeat(1200)}end`;

    await sendInFlock(ada.page, wall);
    await expect(bo.page.getByText(wall)).toBeVisible({ timeout: 25_000 });

    for (const who of [ada.page, bo.page]) {
      const overflow = await who.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
    }
    expect(errors.slice(before)).toEqual([]);
  });

  test('a photo picked from the library reaches the other person', async () => {
    const before = errors.length;
    await requireLive(ada, bo);
    const photo = path.join(__dirname, '..', '..', 'frontend', 'public', 'logo192.png');

    /* COUNT THE BUTTON, NOT THE IMAGE. A photo in a chat that has a viewer
       is wrapped in a button carrying the name ("Open the photo from Ada")
       and the img inside is given an empty alt on purpose, so a screen
       reader announces the control once instead of the picture twice. This
       counted the alt, which is the one thing that is silent by design, so
       it counted nothing whether or not the photo ever arrived. */
    const photos = (page) => page.getByRole('button', { name: /^Open the photo from / });
    const imagesBefore = await photos(bo.page).count();
    await ada.page.locator('input[type="file"]').first().setInputFiles(photo);

    // The preview is the confirm step. If it never appears the picker is dead.
    //
    // It is a strip above the composer now rather than a screen of its own
    // with a "Send photo" button: the thumbnail, a line saying what it is, and
    // a way to take it back. There is nothing named "Send photo" any more, and
    // nothing to send it with but the ordinary Send, which the bar draws for a
    // pending image even with no caption typed. "Remove photo" is the control
    // that only exists while a photo is waiting, so it is what says the
    // confirm step arrived.
    await expect(ada.page.getByRole('button', { name: 'Remove photo' })).toBeVisible({ timeout: 20_000 });
    await ada.page.getByRole('button', { name: 'Send message' }).click();

    await expect(photos(bo.page)).toHaveCount(imagesBefore + 1, { timeout: 25_000 });
    await expect(ada.page.getByText(/^didn't send$/i)).toHaveCount(0);
    expect(errors.slice(before)).toEqual([]);
  });

  test('a photo sent while replying carries the quote, and the reply bar comes down', async () => {
    const before = errors.length;
    test.setTimeout(90_000);
    await requireLive(ada, bo);
    const photo = path.join(__dirname, '..', '..', 'frontend', 'public', 'logo192.png');
    const said = 'which place was this again';
    await sendInFlock(ada.page, said);
    await expect(bo.page.getByText(said)).toBeVisible({ timeout: 20_000 });

    // Bo answers Ada's line with a photo. The quote used to go only with typed
    // words: the photo left loose, and "Replying to" stayed up for the next
    // thing he typed.
    await pressAndHold(bo.page, bo.page.getByText(said));
    await bo.page.getByRole('button', { name: 'Reply', exact: true }).click();
    await expect(bo.page.getByRole('button', { name: 'Cancel reply' })).toBeVisible();
    await bo.page.locator('input[type="file"]').first().setInputFiles(photo);
    await expect(bo.page.getByRole('button', { name: 'Remove photo' })).toBeVisible({ timeout: 20_000 });
    await bo.page.getByRole('button', { name: 'Send message' }).click();

    // The bar is down for Bo, and both of them see the photo as an answer:
    // Ada's line is on screen twice, once as itself and once as the quote
    // over the photo. (The quote is plain text here, not a control, so it is
    // counted by its words.)
    await expect(bo.page.getByRole('button', { name: 'Cancel reply' })).toHaveCount(0, { timeout: 10_000 });
    for (const who of [bo.page, ada.page]) {
      await expect(who.getByText(said)).toHaveCount(2, { timeout: 25_000 });
    }
    await expect(bo.page.getByText(/^didn't send$/i)).toHaveCount(0);
    expect(errors.slice(before)).toEqual([]);
  });

  test('new messages land at the bottom and the thread is already scrolled there', async () => {
    const before = errors.length;
    const FILLER_LINES = 20;
    test.setTimeout(120_000);
    await requireLive(ada, bo);

    // ENOUGH LINES TO OVERFLOW THE THREAD, which is the premise of the last
    // assertion below. It was 14 while the analytics bar sat at the bottom of
    // every app screen; the app no longer shows that bar, the thread is that
    // much taller, and on a 390x664 phone all 14 fit with the thread already
    // at the bottom, so "line 1 is off screen" was testing the bar's height.
    for (let i = 1; i <= FILLER_LINES; i += 1) {
      await sendInFlock(ada.page, `filler line ${i}`);
      await ada.page.waitForTimeout(150);
    }
    await expect(bo.page.getByText(`filler line ${FILLER_LINES}`)).toBeVisible({ timeout: 25_000 });

    // Newest at the bottom, oldest pushed off the top: the arrangement every
    // chat on earth uses, and the one thing a person notices instantly if it
    // is wrong.
    // MESSAGE TEXT IS NOT IN A <p> ANY MORE. The rebuild draws each line in
    // `div.chat-row-body` (components/chat/MessageRow.js), so a sweep over
    // paragraphs came back empty and the order assertion compared two empty
    // arrays, which passes, before falling over on the last-line check.
    const order = await bo.page.evaluate(() => {
      const texts = [...document.querySelectorAll('.chat-row-body')].map((n) => n.textContent);
      return texts.filter((t) => /^filler line \d+$/.test(t));
    });
    expect(order.length, 'no message rows were found at all').toBeGreaterThan(0);
    expect(order).toEqual(order.slice().sort((a, b) => Number(a.split(' ')[2]) - Number(b.split(' ')[2])));
    expect(order[order.length - 1]).toBe(`filler line ${FILLER_LINES}`);

    // Bo never scrolled. The newest line has to be on screen anyway.
    await expect(bo.page.getByText(`filler line ${FILLER_LINES}`)).toBeInViewport();
    await expect(bo.page.getByText('filler line 1', { exact: true })).not.toBeInViewport();

    // And one more arriving live goes underneath, not on top.
    await sendInFlock(ada.page, 'the last word');
    await expect(bo.page.getByText('the last word')).toBeVisible({ timeout: 20_000 });
    await expect(bo.page.getByText('the last word')).toBeInViewport();
    expect(errors.slice(before)).toEqual([]);
  });

  test('every control in the composer\'s plus sheet opens something, and closes again', async () => {
    const before = errors.length;
    // WHAT THIS GUARDS IS THE DEAD BUTTON, not where the buttons live. These
    // three sat behind a "Features" pill in the chat header until the header
    // rebuild moved the whole rail into the composer's plus sheet, labelled
    // "More to send"; the pill, and the header rail behind it, are gone. The
    // rule is unchanged and so is the test: a control that opens nothing is
    // what DESIGN-STANDARD rule 5 bans, and this drives each one and watches for the
    // thing it promises. Two labels moved with the controls -- "Search
    // messages" is "Search chat" on the tile and "Group cash pool" is "Cash
    // pool" -- and the sheet shuts itself on the way, which is why each leg
    // opens it again.
    //
    // The vote panel is the one worth naming: on this stack there is no Places
    // key and location is denied, so it has nothing to list, and an empty sheet
    // with no sentence in it is where a user with location off actually lands.
    await ada.page.getByRole('button', { name: 'More to send' }).click();
    await ada.page.getByRole('button', { name: 'Vote on a venue' }).click();
    // THREE LEGITIMATE EMPTY SENTENCES now, and the one this stack lands on is
    // the third. The panel used to answer an empty tally two ways; it splits
    // the "nothing to vote on" case out since, because "be the first to
    // suggest a venue" is not advice you can take when the list of venues is
    // also empty, which is exactly where a run with no Places key and no
    // location ends up. Any of the three proves the sheet opened and said
    // something honest rather than drawing an empty box, which is the claim.
    await expect(ada.page.getByText(new RegExp('^(' + [
      'No votes yet\\. Be the first to suggest a venue!',
      'No votes yet\\. Vote for a place below, or share one of your own\\.',
      'No votes yet, and no places to suggest just now\\. Search for one instead\\.',
    ].join('|') + ')$'))).toBeVisible({ timeout: 15_000 });
    await ada.page.getByRole('button', { name: 'Close', exact: true }).first().click();
    await expect(composer(ada.page)).toBeVisible();

    await ada.page.getByRole('button', { name: 'More to send' }).click();
    // .last() because the empty-room body draws its own "Invite friends" as
    // well, and the sheet is drawn over it rather than instead of it.
    await ada.page.getByRole('button', { name: 'Invite friends' }).last().click();
    await expect(ada.page.getByRole('heading', { name: 'Invite friends' })).toBeVisible({ timeout: 15_000 });
    await ada.page.getByRole('button', { name: 'Close', exact: true }).first().click();

    await ada.page.getByRole('button', { name: 'More to send' }).click();
    await ada.page.getByRole('button', { name: 'Search chat' }).first().click();
    await expect(ada.page.getByRole('textbox', { name: /search messages in this flock/i })).toBeVisible({ timeout: 15_000 });
    await ada.page.getByRole('button', { name: 'Close search' }).click();
    await expect(composer(ada.page)).toBeVisible();
    expect(errors.slice(before)).toEqual([]);
  });

  test('searching the chat finds a message you can see and says so when nothing matches', async () => {
    const before = errors.length;
    const tag = randomTag(4);
    const needle = `needle ${tag}`;
    const haystack = `haystack ${tag}`;
    // Both sent here, so this spec owns everything it filters and cannot pass
    // by finding nothing to filter.
    await sendInFlock(ada.page, haystack);
    await sendInFlock(ada.page, needle);
    await expect(ada.page.getByText(needle)).toBeVisible({ timeout: 20_000 });

    // Search is a tile in the composer's plus sheet now, named for the thing it
    // searches rather than for what it searches through. Only the door moved:
    // what opens is the same in-thread search box, with the same label.
    await ada.page.getByRole('button', { name: 'More to send' }).click();
    await ada.page.getByRole('button', { name: 'Search chat' }).first().click();
    const box = ada.page.getByRole('textbox', { name: /search messages in this flock/i });
    await box.fill(needle);

    await expect(ada.page.getByText(needle)).toBeVisible({ timeout: 15_000 });
    await expect(ada.page.getByText(haystack)).toHaveCount(0);

    await box.fill('zzzz nothing matches this zzzz');
    await expect(ada.page.getByText(needle)).toHaveCount(0, { timeout: 15_000 });
    // Filtering everything away and drawing nothing at all reads as a broken
    // chat rather than as a search that found nothing.
    await expect(ada.page.getByText('No messages match "zzzz nothing matches this zzzz"')).toBeVisible({ timeout: 10_000 });

    await ada.page.getByRole('button', { name: 'Close search' }).click();
    expect(errors.slice(before)).toEqual([]);
  });

  // Declared last: it walks Ada out of the flock chat and into a private
  // thread, and every spec above expects to find her in the flock chat.
  test('a half-written flock message cannot follow you into a private thread', async () => {
    const before = errors.length;
    test.setTimeout(120_000);
    await requireLive(ada, bo);
    const draft = `not meant for one person ${randomTag(4)}`;

    // Ada starts writing to the whole flock, and does not send it.
    await openFlockChat(ada.page, flockName);
    await composer(ada.page).fill(draft);

    /* OUT BY THE ONLY DOOR THERE IS. This used to leave "the way the screen
       itself offers", by a control that put a place on the table, so the
       composer would still be holding the draft on the way out. Neither
       control does that any more: "Vote on a venue" in the plus sheet and
       "Suggest a place" in an empty room both open a panel OVER the chat, and
       a chat carries no main nav, so Back is the only exit. The rule is
       checked in both directions below instead, which is stronger than the
       single direction this had. */
    await ada.page.getByRole('button', { name: 'Back' }).first().click();
    await expect(ada.page.getByRole('button', { name: /^Messages(,|$)/ })).toBeVisible({ timeout: 20_000 });

    // HALF ONE: the flock keeps what was being written to it. Without this,
    // the check below passes on an app that simply throws every draft away.
    await openFlockChat(ada.page, flockName);
    await expect(composer(ada.page)).toHaveValue(draft);
    await ada.page.getByRole('button', { name: 'Back' }).first().click();
    await expect(ada.page.getByRole('button', { name: /^Messages(,|$)/ })).toBeVisible({ timeout: 20_000 });

    // And opens a one-to-one conversation with one of the people in it.
    await openDmWith(ada.page, bo.name);
    const box = composer(ada.page);
    const send = ada.page.getByRole('button', { name: 'Send message' });

    // HALF TWO: and the private thread has never heard of it. This box is
    // empty, and over an empty box there is no Send button to be armed: it is
    // absent rather than disabled, which is the rule the spec three tests
    // above this one states outright. Asking whether it was disabled, and
    // then force-clicking it, were both waits on a control that is not there.
    await expect(box).toHaveValue('');
    await expect(send).toHaveCount(0);

    // And the sentence Ada was writing to a group of people is nowhere in a
    // private thread with one of them, however long the socket is given.
    await ada.page.waitForTimeout(4_000);
    await expect(ada.page.getByText(draft)).toHaveCount(0);

    // Put her back where the rest of the file expects to find her.
    await openFlockChat(ada.page, flockName);
    expect(errors.slice(before)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// DIRECT MESSAGES
//
// Not serial, for the reason the flock block is not: one red spec must not
// hide the next. The pair is wired up once in beforeAll, and each spec puts
// the two of them back on the thread itself. Fay is a third account nobody is
// connected to, so the "you are not connected yet" state and the typing state
// can both be tested without unpicking the connected pair.
// ---------------------------------------------------------------------------
test.describe('direct messages, with two people watching them', () => {
  const errors = [];
  let dee;
  let eli;
  let fay;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(300_000);
    const { people } = await cast('direct-messages', browser, errors, async () => {
      const tag = randomTag(5);
      return {
        people: [
          await newPerson(browser, `Dee Wm${tag}`, errors),
          await newPerson(browser, `Eli Wm${tag}`, errors),
          await newPerson(browser, `Fay Wm${tag}`, errors, { live: false }),
        ],
      };
    });
    [dee, eli, fay] = people;

    // Dee writes first, which is also what sends the friend request: the
    // message goes with it. On a rerun they are friends and it is a message
    // like any other.
    await openDmWith(dee.page, eli.name);
    await composer(dee.page).fill('hi, it is Dee');
    await dee.page.getByRole('button', { name: 'Send message' }).click();
    await dee.page.waitForTimeout(1_500);
    // Eli takes it, from the friends screen. Conditional, because on a rerun
    // with the same cast the two of them are already connected and there is
    // nothing sitting there to accept.
    await eli.page.getByRole('button', { name: 'Nest' }).click();
    await eli.page.getByRole('button', { name: /add friends/i }).first().click();
    const accept = eli.page.getByRole('button', { name: 'Accept friend request' }).first();
    // With a request waiting, the screen opens on its Requests tab (since the
    // 11-24 rebuild), which has no search box, so the tab strip is the thing
    // every arrival has.
    await eli.page.getByRole('tablist', { name: 'Ways to add friends' }).waitFor({ timeout: 30_000 });
    await eli.page.waitForTimeout(2_000); // the pending-request read lands after the screen
    if (await accept.count()) await accept.click();
    await openDmWith(eli.page, dee.name);

    await waitForLive(dee.page, dee.live, 120_000);
    await waitForLive(eli.page, eli.live, 120_000);
  });

  test.afterAll(async () => {
    await dee?.context.close();
    await eli?.context.close();
    await fay?.context.close();
  });

  test('typing a name into New Message searches for that name', async () => {
    const before = errors.length;
    // Typed one key at a time, because that is the only way anybody has ever
    // entered a name. Every other spec in this file reaches this box with
    // fill(), which sets the whole value in a single event and is therefore
    // the one input method a person cannot perform.
    await fay.page.getByRole('button', { name: /^Messages(,|$)/ }).click();
    await fay.page.getByRole('button', { name: 'New message' }).click();
    const box = fay.page.getByRole('textbox', { name: /search people by name/i });
    await box.click();
    await fay.page.keyboard.type(dee.name, { delay: 90 });

    // What you typed is what is in the box, and the box still has the caret,
    // which on a phone is the difference between the keyboard being up and the
    // keyboard being gone.
    await expect(box).toHaveValue(dee.name);
    await expect(box).toBeFocused();
    await expect(fay.page.getByText(dee.name, { exact: true })).toBeVisible({ timeout: 20_000 });
    expect(errors.slice(before)).toEqual([]);
  });

  // Most of a new account's friends are not on Flock yet. Both searches said
  // "No users found" and stopped there; the code is read as they open, because
  // Fay has never been to Add Friends, where it used to be read.
  test('a name nobody has ends in an invite that can be sent', async () => {
    const page = fay.page;
    await page.evaluate(() => {
      window.__shared = [];
      Object.defineProperty(navigator, 'share', { configurable: true, value: async (d) => { window.__shared.push(d); } });
    });
    const send = async () => {
      const invite = page.getByRole('button', { name: 'Invite a friend' });
      await expect(invite).toBeEnabled({ timeout: 20_000 });
      await invite.click();
    };
    const nobody = 'Zzqx Nobody';

    // The test before this one ends with the sheet open.
    const sheet = page.getByRole('dialog', { name: 'New message' });
    if (!(await sheet.count())) {
      await page.getByRole('button', { name: /^Messages(,|$)/ }).click();
      await page.getByRole('button', { name: 'New message' }).click();
    }
    await page.getByRole('textbox', { name: /search people by name/i }).fill(nobody);
    await expect(page.getByText(`No users found for "${nobody}"`)).toBeVisible({ timeout: 20_000 });
    await send();
    await page.screenshot({ path: test.info().outputPath('invite-new-message.png') });
    await page.getByRole('button', { name: 'Close' }).first().click();

    await page.getByRole('button', { name: 'Discover' }).click();
    // Folded behind the toolbar's own button on a phone.
    const friends = page.getByRole('button', { name: 'Friends', exact: true });
    if (!(await friends.isVisible())) await page.getByRole('button', { name: 'Events and friends' }).click();
    await friends.click();
    await page.getByRole('textbox', { name: /search people by name/i }).fill(nobody);
    await expect(page.getByText(`No users found for "${nobody}"`)).toBeVisible({ timeout: 20_000 });
    await send();
    await page.screenshot({ path: test.info().outputPath('invite-discover.png') });

    const shared = await page.evaluate(() => window.__shared.map((d) => `${d.text || ''} ${d.url || ''}`));
    expect(shared).toHaveLength(2);
    for (const s of shared) expect(s).toMatch(/\/add\/FLOCK-[A-Z0-9]{8}/);
    await page.getByRole('button', { name: 'Close' }).first().click();
    await page.getByRole('button', { name: /^Messages(,|$)/ }).click();
  });

  test('the first message to somebody new goes with a friend request, and says it is waiting', async () => {
    const before = errors.length;
    await requireLive(dee);
    // Dee has never met Fay, so this is the cold-start case. On a rerun with
    // the same cast the message is already waiting and the box is already shut.
    const waiting = dee.page.getByText('Sent with your friend request');
    await openDmWith(dee.page, fay.name);
    await dee.page.waitForTimeout(1_500);
    if (!(await waiting.count())) {
      await composer(dee.page).fill('are you there');
      await dee.page.getByRole('button', { name: 'Send message' }).click();
    }

    // It is not in a conversation until they accept, so the screen has to say
    // that in words rather than leave a sent-looking bubble sitting there.
    await expect(waiting).toBeVisible({ timeout: 25_000 });
    await expect(dee.page.getByText(`You can write more once ${fay.name} accepts your friend request.`)).toBeVisible();
    await expect(composer(dee.page)).toBeDisabled();
    expect(errors.slice(before)).toEqual([]);
  });

  test('a DM reaches the other person without them reloading', async () => {
    const before = errors.length;
    test.setTimeout(120_000);
    await requireLive(dee, eli);
    await openDmWith(dee.page, eli.name);
    await openDmWith(eli.page, dee.name);

    // Tagged per run for the same reason the reaction spec below tags its
    // message: the dee and eli accounts are reused across runs from the cast
    // file, so a fixed string accumulates in the thread and a second run finds
    // two of it, which trips Playwright's strict mode before the socket is ever
    // in question. A unique line each run keeps the assertion about delivery.
    const tag = randomTag(4);
    const said = `meet at the corner by nine ${tag}`;
    await composer(dee.page).fill(said);
    await dee.page.getByRole('button', { name: 'Send message' }).click();

    await expect(eli.page.getByText(said)).toBeVisible({ timeout: 25_000 });
    await expect(dee.page.getByText(said)).toBeVisible();

    // And back the other way, because a one-directional socket is still broken.
    const replied = `yes, bring the cards ${tag}`;
    await composer(eli.page).fill(replied);
    await eli.page.getByRole('button', { name: 'Send message' }).click();
    await expect(dee.page.getByText(replied)).toBeVisible({ timeout: 25_000 });
    expect(errors.slice(before)).toEqual([]);
  });

  // The iPhone app's keyboard, as its native half reports it: an event on
  // window with the height on it, and a web view that does not resize. The
  // message box has to move itself, and until 2026-12-17 it never did there.
  test('the message box rides on top of the keyboard, with the newest message above it', async () => {
    const before = errors.length;
    test.setTimeout(140_000);
    await requireLive(dee, eli);
    await openDmWith(dee.page, eli.name);
    const { page } = dee;
    const KEYS = 336;

    // Enough of a thread to scroll, so the newest line starts where the keys land.
    const tag = randomTag(4);
    for (let i = 1; i <= 8; i += 1) {
      await composer(page).fill(`line ${i} ${tag}`);
      await page.getByRole('button', { name: 'Send message' }).click();
      await expect(page.getByText(`line ${i} ${tag}`)).toBeVisible({ timeout: 25_000 });
    }
    const newest = page.getByText(`line 8 ${tag}`);
    const keyboard = (name, height) => page.evaluate(([type, px]) => {
      const e = new Event(type);
      if (px) e.keyboardHeight = px;
      window.dispatchEvent(e);
    }, [name, height]);
    const bottomOf = async (locator) => {
      const box = await locator.boundingBox();
      return Math.round(box.y + box.height);
    };
    const screenHeight = page.viewportSize().height;

    await composer(page).focus();
    const restingAt = await bottomOf(composer(page));
    const backTop = (await page.getByRole('button', { name: 'Back' }).first().boundingBox()).y;
    await keyboard('keyboardWillShow', KEYS);

    // Part way up, nothing from the thread is drawn over the header.
    await page.waitForTimeout(120);
    expect(await page.getByRole('button', { name: 'Back' }).first().evaluate((el) => {
      const b = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2));
    })).toBe(true);

    await page.waitForTimeout(500);
    expect(await bottomOf(composer(page))).toBeLessThanOrEqual(screenHeight - KEYS);
    expect(await bottomOf(newest)).toBeLessThanOrEqual((await composer(page).boundingBox()).y);
    expect((await page.getByRole('button', { name: 'Back' }).first().boundingBox()).y).toBe(backTop);

    // And it can be typed in and sent from up there.
    const typed = `sent over the keys ${tag}`;
    await composer(page).fill(typed);
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(composer(page)).toHaveValue('');
    await expect(page.getByText(typed)).toBeVisible({ timeout: 25_000 });
    // Tapping Send takes the focus and leaves the keys up.
    expect(await bottomOf(composer(page))).toBeLessThanOrEqual(screenHeight - KEYS);
    expect(await bottomOf(page.getByText(typed))).toBeLessThanOrEqual((await composer(page).boundingBox()).y);

    await keyboard('keyboardWillHide');
    await page.waitForTimeout(500);
    expect(Math.abs((await bottomOf(composer(page))) - restingAt)).toBeLessThanOrEqual(1);
    expect(errors.slice(before)).toEqual([]);
  });

  test('a DM reaction reaches the other person and survives a reload', async () => {
    const before = errors.length;
    test.setTimeout(140_000);
    await requireLive(dee, eli);
    await openDmWith(dee.page, eli.name);
    await openDmWith(eli.page, dee.name);

    const said = `pin this one ${randomTag(4)}`;
    await composer(dee.page).fill(said);
    await dee.page.getByRole('button', { name: 'Send message' }).click();
    await expect(eli.page.getByText(said)).toBeVisible({ timeout: 25_000 });

    // Eli taps Dee's message and picks a heart.
    await pressAndHold(eli.page, eli.page.getByText(said));
    await eli.page.getByRole('button', { name: 'React with ❤️' }).click({ timeout: 15_000 });

    // The reaction pill is a button whose accessible name leads with the
    // emoji and the count ("❤️ 1 reaction. Tap to react"), not a bare span.
    const pill = (page) => page.getByRole('button', { name: /^❤️ / }).first();
    await expect(pill(eli.page)).toBeVisible({ timeout: 15_000 });
    // Dee sees it without reloading.
    await expect(pill(dee.page)).toBeVisible({ timeout: 25_000 });

    // And it is still there after a reload, for the person who left it.
    await reopenApp(eli);
    await openDmWith(eli.page, dee.name);
    await expect(pill(eli.page)).toBeVisible({ timeout: 25_000 });
    expect(errors.slice(before)).toEqual([]);
  });

  // Last in the group on purpose: it reloads Eli with a stand-in Notification
  // object, and nothing after it should inherit that.
  // The link a tapped "accepted your friend request" opens. Eli and Fay are
  // friends here and have never written, which is the thread that has nothing
  // in it to take a name from.
  test('a tapped "accepted your friend request" opens the chat with that friend, by name', async () => {
    const before = errors.length;
    const client = new Client({ connectionString: PG_URL });
    await client.connect();
    let fayId;
    let deeId;
    try {
      const idOf = async (name) => (await client.query('SELECT id FROM users WHERE name = $1', [name])).rows[0].id;
      const eliId = await idOf(eli.name);
      fayId = await idOf(fay.name);
      deeId = await idOf(dee.name);
      await client.query(
        `INSERT INTO friendships (requester_id, addressee_id, status) SELECT $1, $2, 'accepted'
          WHERE NOT EXISTS (SELECT 1 FROM friendships WHERE (requester_id = $1 AND addressee_id = $2) OR (requester_id = $2 AND addressee_id = $1))`,
        [eliId, fayId]
      );
    } finally {
      await client.end();
    }

    await eli.page.goto(`/?tab=you&friend=${fayId}`);
    await expect(eli.page.getByRole('heading', { name: `Chat with ${fay.name}` })).toBeVisible({ timeout: 30_000 });
    await expect(composer(eli.page)).toBeEnabled();
    // Still there, and still named, once the conversation list has answered.
    await eli.page.waitForTimeout(3_000);
    await expect(eli.page.getByRole('heading', { name: `Chat with ${fay.name}` })).toBeVisible();
    await eli.page.screenshot({ path: test.info().outputPath('accepted-opens-chat.png') });

    // A friend you have been writing to opens on what was said.
    await eli.page.goto(`/?tab=you&friend=${deeId}`);
    await expect(eli.page.getByRole('heading', { name: dee.name, exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(eli.page.getByText('hi, it is Dee').first()).toBeVisible({ timeout: 20_000 });

    // Somebody who is not a friend: You, and no chat.
    await dee.page.goto(`/?tab=you&friend=${fayId}`);
    await expect(dee.page.getByRole('button', { name: 'You', exact: true })).toBeVisible({ timeout: 30_000 });
    await dee.page.waitForTimeout(3_000);
    await expect(composer(dee.page)).toHaveCount(0);

    // A link stays in the address bar, so a reload after it opens it again.
    // The next test starts with one, from the app itself.
    await eli.page.goto('/app');
    await dee.page.goto('/app');
    expect(errors.slice(before)).toEqual([]);
  });

  test('a thread you have written in asks about notifications once, and only from its button', async () => {
    const before = errors.length;
    test.setTimeout(120_000);
    // A phone that can be asked and has not been. The test browser has no
    // Notification object at all, which the app reads as a device that cannot
    // be notified and never asks.
    await eli.context.addInitScript(() => {
      if (typeof window.Notification !== 'undefined') return;
      window.Notification = { permission: 'default', requestPermission: () => Promise.resolve('default') };
    });
    await reopenApp(eli);
    await openDmWith(eli.page, dee.name);

    await composer(eli.page).fill(`are you around later ${randomTag(4)}`);
    await eli.page.getByRole('button', { name: 'Send message' }).click();

    const ask = eli.page.getByText('Know when they answer', { exact: true });
    await expect(ask).toBeVisible({ timeout: 20_000 });
    await expect(eli.page.getByText('Flock can tell you when they reply here.', { exact: true })).toBeVisible();
    if (process.env.E2E_SHOT_DIR) {
      await eli.page.screenshot({ path: `${process.env.E2E_SHOT_DIR}/dm-notification-ask.png` });
    }

    // This build has no push project behind it, so the answer is "not on",
    // said plainly, and the row is not drawn a second time.
    await eli.page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(eli.page.getByText(/notifications aren't on/i).first()).toBeVisible({ timeout: 10_000 });
    await expect(ask).toHaveCount(0);
    await reopenApp(eli);
    await openDmWith(eli.page, dee.name);
    await expect(composer(eli.page)).toBeVisible();
    await expect(ask).toHaveCount(0);
    expect(errors.slice(before)).toEqual([]);
  });
});
