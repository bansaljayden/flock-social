/* A venue owner's way in, through the screen.
 *
 * A new owner signs up at the venue portal and is told to confirm their
 * email. The link in that email loads the app afresh: signed in, an ordinary
 * account until onboarding finishes, and with nothing in memory saying where
 * it came from. That load used to open the consumer home screen, which has no
 * door to venue onboarding at all.
 *
 * Each test has its own client address, for the reason signup.spec.js gives.
 */
'use strict';

const { test, expect } = require('@playwright/test');
const { newEmail, adultDob, signUp, pinToLocalApi, failOnPageErrors } = require('./helpers');

const PASSWORD = 'E2eTesting!2026';
const WELCOME = /welcome to flock for venues/i;

function clientIp() {
  const r = () => Math.floor(Math.random() * 256);
  return `198.18.${r()}.${r()}`;
}

test('a new owner who confirms their email lands in venue onboarding, not the consumer app', async ({ page }) => {
  const errors = [];
  failOnPageErrors(page, errors);
  const offences = pinToLocalApi(page);
  await page.setExtraHTTPHeaders({ 'X-Forwarded-For': clientIp() });

  await page.goto('/app?venue=true');
  await expect(page.getByRole('heading', { name: /venue portal/i })).toBeVisible();
  await page.getByRole('button', { name: /create an account/i }).click();
  await expect(page.getByRole('heading', { name: /register your venue/i })).toBeVisible();

  await page.locator('#venue-name').fill('Olive Owner');
  await page.locator('#venue-dob').fill(adultDob().slice(0, 4));
  await page.locator('#venue-email').fill(newEmail('venue-owner'));
  await page.locator('#venue-password').fill(PASSWORD);
  await page.getByRole('button', { name: /^create account$/i }).click();

  // Either the confirm screen (the ordinary answer) or straight in.
  const confirm = page.getByRole('heading', { name: /confirm your email/i });
  const welcome = page.getByRole('heading', { name: WELCOME });
  await expect(confirm.or(welcome)).toBeVisible({ timeout: 15_000 });

  if (await confirm.isVisible()) {
    // What the link in the email does once it has been confirmed: a fresh
    // load of the app at this address, with the session already stored.
    await page.goto('/?email_verified=1');
  }
  await expect(welcome).toBeVisible({ timeout: 15_000 });

  // A reload in the middle of it comes back to onboarding too.
  await page.goto('/app');
  await expect(welcome).toBeVisible({ timeout: 15_000 });

  // Saying "not a venue" is the way out, and it stays out.
  await page.getByRole('button', { name: /not a venue\? back to flock/i }).click();
  await expect(welcome).toBeHidden();
  await page.goto('/app');
  await expect(page.getByRole('navigation').first()).toBeVisible({ timeout: 15_000 });
  await expect(welcome).toBeHidden();

  expect(offences).toEqual([]);
  expect(errors).toEqual([]);
});

test('the venue link opens onboarding for somebody already signed in to an ordinary account', async ({ page }) => {
  const errors = [];
  failOnPageErrors(page, errors);
  await page.setExtraHTTPHeaders({ 'X-Forwarded-For': clientIp() });

  const { offences } = await signUp(page, 'venue-door');
  // The ordinary sign-up stops on its own confirm screen; this is its way on.
  await page.getByRole('button', { name: /continue for now, confirm later/i }).click({ timeout: 20_000 });
  await expect(page.getByRole('navigation').first()).toBeVisible({ timeout: 20_000 });

  await page.goto('/app?venue=true');
  await expect(page.getByRole('heading', { name: WELCOME })).toBeVisible({ timeout: 15_000 });

  expect(offences).toEqual([]);
  expect(errors).toEqual([]);
});
