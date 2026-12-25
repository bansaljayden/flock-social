/* Shared helpers for the end to end specs. */
'use strict';

const path = require('path');
const { createRequire } = require('module');
const { expect, devices } = require('@playwright/test');

const API_BASE = `http://127.0.0.1:${process.env.E2E_API_PORT || 5199}`;
const WEB = `http://127.0.0.1:${process.env.E2E_WEB_PORT || 3199}`;
const PG_URL = `postgresql://postgres:postgres@127.0.0.1:${process.env.E2E_PG_PORT || 59610}/flock_e2e`;
const PASSWORD = 'E2eTesting!2026';

const backendRequire = createRequire(path.join(__dirname, '..', '..', 'backend', 'package.json'));

/** A fresh address per spec, so parallel specs cannot collide on one account. */
function newEmail(tag) {
  const rand = Math.random().toString(36).slice(2, 8);
  return `e2e-${tag}-${Date.now().toString(36)}-${rand}@example.com`;
}

/* Specs name plans, people and messages with a random base-36 suffix so that parallel
   runs cannot collide. */
const { moderateText } = require('../../backend/utils/moderation');

function randomTag(length = 4) {
  for (;;) {
    const tag = Math.random().toString(36).slice(2, 2 + length);
    if (tag.length === length && moderateText(`tag ${tag}`).allowed) return tag;
  }
}

/** Old enough to pass the 13 floor with room to spare, as YYYY-MM-DD. */
function adultDob() {
  const d = new Date();
  return `${d.getFullYear() - 22}-06-15`;
}

/** A request cannot be misread. */
function pinToLocalApi(page) {
  const offences = [];
  page.on('request', (req) => {
    const url = req.url();
    if (!url.includes('/api/')) return;
    if (url.startsWith(API_BASE) || url.startsWith(WEB)) return;
    offences.push(url);
  });
  return offences;
}

/** Create an account through the real signup screen and land in the app. */
async function signUp(page, tag, name = 'Ada Tester') {
  const email = newEmail(tag);
  const offences = pinToLocalApi(page);

  await page.goto('/app');
  await page.getByRole('button', { name: /create an account/i }).click();

  await page.getByRole('textbox', { name: /^name$/i }).fill(name);
  await page.getByRole('textbox', { name: /email/i }).fill(email);
  await page.getByRole('textbox', { name: /password/i }).first().fill(PASSWORD);

  // The birth screen is deliberately neutral: it prints no threshold and caps nothing, so
  // this types a real value rather than picking an option.
  const dob = page.getByRole('textbox', { name: /birth|date/i }).first();
  if (await dob.count()) await dob.fill(adultDob().slice(0, 4));

  await page.getByRole('button', { name: /^create account$/i }).click();
  return { email, name, offences };
}

/** A client address of this test's own, so one test's lockout is one test's. */
function clientIp() {
  const r = () => Math.floor(Math.random() * 256);
  return `198.18.${r()}.${r()}`;
}

async function withDb(work) {
  const { Client } = backendRequire('pg');
  const client = new Client({ connectionString: PG_URL });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** The one UPDATE that clicking a verification link performs. Creating or joining a flock needs it. */
async function confirmEmail(email) {
  const r = await withDb((c) => c.query(
    'UPDATE users SET email_verified = TRUE, verified_email = email WHERE LOWER(email) = LOWER($1) RETURNING id',
    [email]
  ));
  if (r.rowCount !== 1) throw new Error(`no account to confirm for ${email}`);
  return r.rows[0].id;
}

/** A phone context matching the project config, for a second person. */
const phoneContext = (browser) => browser.newContext({ ...devices['iPhone 13'], baseURL: WEB, permissions: [] });

/** Sign up, confirm the address, and come back through the sign-in screen to Nest. */
async function signUpConfirmed(page, tag, name) {
  const { email, offences } = await signUp(page, tag, name);
  await expect(page.getByRole('heading', { name: /confirm your email/i })).toBeVisible({ timeout: 30_000 });
  const id = await confirmEmail(email);

  await page.getByRole('button', { name: /^sign in$/i }).click();
  await expect(page.getByRole('heading', { name: /welcome back|plan the night/i })).toBeVisible({ timeout: 20_000 });
  await page.getByRole('textbox', { name: /email/i }).fill(email);
  await page.getByRole('textbox', { name: /password/i }).first().fill(PASSWORD);
  await page.getByRole('button', { name: /^sign in$/i }).click();
  await expect(page.getByRole('button', { name: /^start a flock$/i }).first()).toBeVisible({ timeout: 40_000 });
  return { email, id, name, offences };
}

/** A whole person: own context, own address, own confirmed account, standing on Nest. */
async function newPerson(browser, tag, firstName = 'Ada') {
  const context = await phoneContext(browser);
  const page = await context.newPage();
  const errors = [];
  failOnPageErrors(page, errors);
  await page.setExtraHTTPHeaders({ 'X-Forwarded-For': clientIp() });
  const surname = `Q${randomTag(5)}`;
  const account = await signUpConfirmed(page, tag, `${firstName} ${surname}`);
  await expect(page.getByRole('heading', { name: new RegExp(`hey, ${firstName}`, 'i') }))
    .toBeVisible({ timeout: 30_000 });
  return { context, page, firstName, surname, errors, ...account };
}

/** Past the confirm-your-email screen a brand new account lands on, to the tab bar. */
async function intoTheApp(page) {
  const nav = page.getByRole('navigation', { name: 'Main' });
  for (let i = 0; i < 6 && !(await nav.isVisible().catch(() => false)); i += 1) {
    const out = page.getByRole('button', { name: /^(not now|skip|continue for now, confirm later)$/i }).first();
    if (await out.count()) await out.click().catch(() => {});
    await page.waitForTimeout(1500);
  }
  await expect(nav).toBeVisible({ timeout: 30_000 });
  return nav;
}

/** Go to one of the five tabs, stepping back out of a chat first if need be. */
async function goTab(page, label) {
  const nav = page.getByRole('navigation', { name: 'Main' });
  for (let i = 0; i < 3; i += 1) {
    if (await nav.isVisible().catch(() => false)) break;
    const back = page.getByRole('button', { name: /^back/i }).first();
    if (!(await back.count())) break;
    await back.click();
  }
  await expect(nav, `no bottom tab bar to reach "${label}" from, after backing out`).toBeVisible();
  // A prefix: a tab with something unread carries a count after its name.
  await nav.getByRole('button', { name: new RegExp(`^${label}(,|$)`) }).click();
}

/** SearchInputLocal commits on a 120ms timer, so a fill then click loses it. */
async function typeInto(locator, value) {
  await locator.fill(value);
  await expect(locator).toHaveValue(value);
  await locator.page().waitForTimeout(250);
}

/** The message field, in a flock thread or in a DM. */
const composer = (page) => page.getByRole('textbox', { name: /^Message / });

/** Type into the flock composer, press Send, and wait for the box to clear. */
async function sendInFlock(page, text) {
  await composer(page).fill(text);
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(composer(page)).toHaveValue('', { timeout: 10_000 });
}

/** Press and hold a message, the way a thumb does, to raise its actions. */
async function pressAndHold(page, locator) {
  await locator.hover();
  await page.mouse.down();
  await page.waitForTimeout(600);
  await page.mouse.up();
}

const IN_CHAT = (page) => page.getByRole('button', { name: 'More to send' });

/** Open the emergency sheet and wait until it takes taps: the click of the tap that opened it is
 *  dropped (frontend/src/lib/tapClick.js). */
async function openEmergencySheet(page) {
  await page.getByRole('button', { name: 'Safety and emergency SOS' }).click();
  await page.waitForTimeout(450);
}

/** Assert the page is inside THIS flock's chat. */
async function expectInFlockChat(page, name, timeout = 25_000) {
  await expect(page.getByRole('button', { name: 'Open the plan' })).toContainText(name, { timeout });
}

/** Past the share step a new flock ends on, into its chat. */
async function pastTheShareStep(page, name) {
  await expect(page.getByRole('heading', { name: `${name} is made.`, exact: true })).toBeVisible({ timeout: 40_000 });
  await page.getByRole('button', { name: /^not now$/i }).click();
}

/** Create a flock from the home screen with nothing but a name. */
async function createFlockNamed(page, name) {
  await goTab(page, 'Nest');
  await page.getByRole('button', { name: /start a flock/i }).first().click();
  await expect(page.getByRole('heading', { name: /start a flock/i })).toBeVisible();
  await typeInto(page.getByLabel(/what.s the plan/i), name);
  await page.getByRole('button', { name: /create flock/i }).click();
  await pastTheShareStep(page, name);
  await expectInFlockChat(page, name);
}

/** Create a flock and invite the named people. Two at least: a flock of two is a direct message. */
async function createFlockWith(page, name, inviteeNames, { budget = false } = {}) {
  await page.getByRole('button', { name: /^start a flock$/i }).click();
  await page.getByRole('textbox', { name: /what's the plan/i }).fill(name);
  if (budget) await page.getByRole('switch', { name: 'Group budget' }).click();
  for (const who of inviteeNames) {
    await page.getByRole('textbox', { name: /search people by name/i }).fill(who);
    await expect(page.getByRole('button', { name: new RegExp(who) }).first()).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: new RegExp(who) }).first().click();
  }
  await page.getByRole('button', { name: /create flock/i }).click();
  await pastTheShareStep(page, name);
  await expect(IN_CHAT(page)).toBeVisible({ timeout: 40_000 });
}

/** Wait for a toast by text. Toasts are how this app reports almost everything. */
async function expectToast(page, re) {
  await expect(page.getByText(re).first()).toBeVisible({ timeout: 12_000 });
}

/** Fail the spec on a React crash or an unhandled error in the page. */
function failOnPageErrors(page, errors) {
  page.on('pageerror', (err) => errors.push(String(err && err.message ? err.message : err)));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    // React's own "not valid as a React child" and hook warnings are the class
    // that has actually shipped here, so they are failures rather than noise.
    if (/not valid as a React child|Maximum update depth|Rendered more hooks/i.test(text)) {
      errors.push(text);
    }
  });
}

module.exports = {
  API_BASE, WEB, PASSWORD, newEmail, randomTag, adultDob, clientIp, withDb, confirmEmail, phoneContext,
  signUp, signUpConfirmed, newPerson, goTab, typeInto, composer, pressAndHold, sendInFlock,
  intoTheApp, openEmergencySheet, createFlockNamed, createFlockWith, IN_CHAT, expectInFlockChat, expectToast,
  pinToLocalApi, failOnPageErrors,
};
