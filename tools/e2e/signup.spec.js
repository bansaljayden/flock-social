/* Signup, the age gate, and the first five minutes of a brand new account. */
'use strict';

const { test, expect } = require('@playwright/test');
const { newEmail, adultDob, pinToLocalApi, failOnPageErrors } = require('./helpers');

const PASSWORD = 'E2eTesting!2026';

/** A client address of this test's own, so one test's lockout is one test's. */
function clientIp() {
  const r = () => Math.floor(Math.random() * 256);
  return `198.18.${r()}.${r()}`;
}

/** Land on the signup form the way a new person does: from the sign-in screen. */
async function openSignupForm(page) {
  await page.setExtraHTTPHeaders({ 'X-Forwarded-For': clientIp() });
  await page.goto('/app');
  await page.getByRole('button', { name: /create an account/i }).click();
  await expect(page.getByRole('heading', { name: /create your account/i })).toBeVisible();
}

/** Fill the four fields and tap Create account. */
async function submitSignup(page, { name = 'Ada Tester', email, dob = adultDob(), password = PASSWORD }) {
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('Email', { exact: true }).fill(email);
  // The screen collects four digits and derives YYYY-12-31 before sending, so the server,
  // the validator and the age arithmetic never moved.
  await page.getByLabel('Year of birth', { exact: true }).fill(String(dob).slice(0, 4));
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: /^create account$/i }).click();
}

/** The real path a new account takes into the app. */
async function signUpAndSignIn(page, tag, name = 'Ada Tester') {
  const email = newEmail(tag);
  await openSignupForm(page);
  await submitSignup(page, { email, name });
  await expect(page.getByRole('heading', { name: /confirm your email/i })).toBeVisible({ timeout: 20_000 });

  await page.getByRole('button', { name: /^sign in$/i }).click();
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: /^sign in$/i }).click();
  await expect(page.getByText(/no flocks yet/i)).toBeVisible({ timeout: 25_000 });
  return email;
}

const normalise = (s) => s.replace(/\s+/g, ' ').trim();

// Written as an escape on purpose, so this file does not itself contain the
// character it is here to keep out of the product.
const EM_DASH = '\u2014';


test('a good signup lands somewhere that names the address and says what to do next', async ({ page }) => {
  const errors = [];
  failOnPageErrors(page, errors);
  const offences = pinToLocalApi(page);

  const email = newEmail('signup');
  await openSignupForm(page);
  await submitSignup(page, { email });

  // The person has to be able to tell WHICH mailbox this account is waiting on, otherwise
  // a typo in the address is unrecoverable and invisible.
  await expect(page.getByRole('heading', { name: /confirm your email/i })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(email, { exact: false })).toBeVisible();
  // And a way onward, not a cul de sac.
  await expect(page.getByRole('button', { name: /send the link( again)?/i })).toBeEnabled();
  await expect(page.getByRole('button', { name: /^sign in$/i })).toBeEnabled();

  expect(errors).toEqual([]);
  expect(offences).toEqual([]);
});

test('the password rules printed on the screen are the rules the server enforces', async ({ page }) => {
  const errors = [];
  failOnPageErrors(page, errors);

  await openSignupForm(page);

  // A password that breaks two of the three printed rules. The checklist has to
  // say so, and the form has to refuse.
  await page.getByLabel('Password', { exact: true }).fill('aaaaaaaa');
  const checklist = page.getByRole('list', { name: /password requirements/i });
  await expect(checklist).toContainText(/8 characters, met/i);
  await expect(checklist).toContainText(/one uppercase letter, not met/i);
  await expect(checklist).toContainText(/one number, not met/i);

  await page.getByLabel('Name', { exact: true }).fill('Ada Tester');
  await page.getByLabel('Email', { exact: true }).fill(newEmail('pwbad'));
  await page.getByLabel('Year of birth', { exact: true }).fill(adultDob().slice(0, 4));
  await page.getByRole('button', { name: /^create account$/i }).click();
  await expect(page.getByText(/password is missing a requirement/i)).toBeVisible();
  await expect(page.getByRole('heading', { name: /create your account/i })).toBeVisible();

  // Now the weakest password the checklist is willing to call complete.
  const email = newEmail('pwmin');
  await page.getByLabel('Password', { exact: true }).fill('Aaaaaaa1');
  await expect(checklist).toContainText(/8 characters, met/i);
  await expect(checklist).toContainText(/one uppercase letter, met/i);
  await expect(checklist).toContainText(/one number, met/i);
  await expect(checklist).not.toContainText(/not met/i);
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByRole('button', { name: /^create account$/i }).click();

  await expect(page.getByRole('heading', { name: /confirm your email/i })).toBeVisible({ timeout: 20_000 });
  expect(errors).toEqual([]);
});

test('an address that already has an account is refused in words that say so', async ({ page }) => {
  const errors = [];
  failOnPageErrors(page, errors);

  const email = newEmail('taken');
  await openSignupForm(page);
  await submitSignup(page, { email });
  await expect(page.getByRole('heading', { name: /confirm your email/i })).toBeVisible({ timeout: 20_000 });

  // Signup stores a token, so /app would now open the product. Come back the way
  // somebody on a second device does: with nothing remembered.
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await openSignupForm(page);
  await submitSignup(page, { email });

  await expect(page.getByText(/already has a Flock account/i)).toBeVisible({ timeout: 20_000 });
  // Still on the form, with a route to the account they evidently have.
  await expect(page.getByRole('heading', { name: /create your account/i })).toBeVisible();
  await expect(page.getByRole('button', { name: /^sign in$/i })).toBeVisible();
  expect(errors).toEqual([]);
});

test('a throwaway mailbox is refused, and the refusal says what to use instead', async ({ page }) => {
  const errors = [];
  failOnPageErrors(page, errors);

  await openSignupForm(page);
  await submitSignup(page, { email: `e2e-signup-${Date.now().toString(36)}@mailinator.com` });

  await expect(page.getByText(/temporary email addresses cannot be used/i)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/use an address you keep/i)).toBeVisible();
  await expect(page.getByRole('heading', { name: /create your account/i })).toBeVisible();
  expect(errors).toEqual([]);
});


test('a plainly under 13 date is refused, and the refusal teaches no age', async ({ page }) => {
  const errors = [];
  failOnPageErrors(page, errors);

  await openSignupForm(page);

  // Nothing on the form may print the threshold or cap the picker.
  const dobField = page.getByLabel('Year of birth', { exact: true });
  expect(await dobField.getAttribute('max')).toBeNull();
  expect(await dobField.getAttribute('min')).toBeNull();
  const formText = normalise(await page.locator('form').innerText());
  expect(formText).not.toMatch(/\b(13|thirteen)\b/i);
  expect(formText).not.toMatch(/\d+\s*(\+|or older|years old|and over)/i);
  // The hint under the field says what the date is for and why it is asked,
  // and stops there.
  expect(normalise(await page.locator('#signup-dob-hint').innerText()))
    .toBe('We use this to check your age, which the law requires.');

  const nineYearsOld = `${new Date().getFullYear() - 9}-04-04`;
  await submitSignup(page, { email: newEmail('young'), dob: nineYearsOld });

  const refusal = page.getByText(/can't create a flock account for you/i);
  await expect(refusal).toBeVisible({ timeout: 20_000 });

  // The refusal itself must not name a number or an age either.
  const said = normalise(await refusal.innerText());
  expect(said).not.toMatch(/\d/);
  expect(said).not.toMatch(/age|old|young|birthday|13/i);
  expect(errors).toEqual([]);
});

test('typing an older date straight after being refused does not get in', async ({ page }) => {
  const errors = [];
  failOnPageErrors(page, errors);

  // One fixed address for the whole test, so this is the back button case and
  // not two unrelated attempts.
  const ip = clientIp();
  await page.setExtraHTTPHeaders({ 'X-Forwarded-For': ip });
  await page.goto('/app');
  await page.getByRole('button', { name: /create an account/i }).click();

  const email = newEmail('backbutton');
  await submitSignup(page, { email, dob: `${new Date().getFullYear() - 9}-04-04` });
  await expect(page.getByText(/can't create a flock account for you/i)).toBeVisible({ timeout: 20_000 });

  // Same mailbox, older year, form still filled in. This is the exact move the
  // lockout exists to answer.
  await page.getByLabel('Year of birth', { exact: true }).fill(adultDob().slice(0, 4));
  await page.getByRole('button', { name: /^create account$/i }).click();
  await expect(page.getByText(/can't create a flock account for you/i)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('heading', { name: /confirm your email/i })).toHaveCount(0);

  // A fresh mailbox from the same device does not get around it either.
  await page.getByLabel('Email', { exact: true }).fill(newEmail('backbutton2'));
  await page.getByRole('button', { name: /^create account$/i }).click();
  await expect(page.getByText(/can't create a flock account for you/i)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('heading', { name: /confirm your email/i })).toHaveCount(0);

  // A different person on a different connection is not swept up in it.
  await page.setExtraHTTPHeaders({ 'X-Forwarded-For': clientIp() });
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await page.goto('/app');
  await page.getByRole('button', { name: /create an account/i }).click();
  await submitSignup(page, { email: newEmail('bystander') });
  await expect(page.getByRole('heading', { name: /confirm your email/i })).toBeVisible({ timeout: 20_000 });

  expect(errors).toEqual([]);
});


test('the confirm screen claim about the email matches what the server actually did', async ({ page }) => {
  const errors = [];
  failOnPageErrors(page, errors);

  // Whatever that answer is, the screen has to agree with it.
  let signupBody = null;
  page.on('response', async (res) => {
    if (res.url().includes('/api/auth/signup') && res.request().method() === 'POST') {
      signupBody = await res.json().catch(() => null);
    }
  });

  await openSignupForm(page);
  await submitSignup(page, { email: newEmail('claim') });
  await expect(page.getByRole('heading', { name: /confirm your email/i })).toBeVisible({ timeout: 20_000 });

  expect(signupBody, 'the signup response was not readable').not.toBeNull();
  const serverSentIt = signupBody.verificationSent === true;
  const screenSaysSent = (await page.getByText(/we sent a link/i).count()) > 0;
  expect(screenSaysSent, `screen claims a link was sent: ${screenSaysSent}; server reported verificationSent: ${signupBody.verificationSent}`)
    .toBe(serverSentIt);

  expect(errors).toEqual([]);
});


test('nothing on the way in spins forever or flashes an error before the data lands', async ({ page }) => {
  const errors = [];
  failOnPageErrors(page, errors);
  await page.setExtraHTTPHeaders({ 'X-Forwarded-For': clientIp() });

  const badWords = /went wrong|failed|unable to|couldn't|could not|something broke/i;
  await page.goto('/app', { waitUntil: 'commit' });
  const beforeForm = [];
  for (let i = 0; i < 12; i++) {
    beforeForm.push(normalise(await page.locator('body').innerText().catch(() => '')));
    if (/welcome back|plan the night/i.test(beforeForm[beforeForm.length - 1])) break;
    await page.waitForTimeout(250);
  }
  await expect(page.getByRole('heading', { name: /welcome back|plan the night/i })).toBeVisible({ timeout: 15_000 });
  for (const frame of beforeForm) expect(frame).not.toMatch(badWords);

  const email = newEmail('firstpaint');
  await page.getByRole('button', { name: /create an account/i }).click();
  await submitSignup(page, { email });
  await expect(page.getByRole('heading', { name: /confirm your email/i })).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: /^sign in$/i }).click();
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: /^sign in$/i }).click();

  await expect(page.getByText(/no flocks yet/i)).toBeVisible({ timeout: 25_000 });
  // Give every first-screen fetch time to finish, then insist nothing is still pretending
  // to load.
  await page.waitForTimeout(6_000);
  const settled = normalise(await page.locator('body').innerText());
  expect(settled).not.toMatch(/loading|please wait|…$/i);
  expect(settled).not.toMatch(badWords);
  expect(errors).toEqual([]);
});

test('every empty panel a brand new account meets explains itself', async ({ page }) => {
  const errors = [];
  failOnPageErrors(page, errors);
  await signUpAndSignIn(page, 'empty');

  // Home. Zero flocks, zero friends.
  await expect(page.getByText(/no flocks yet/i)).toBeVisible();
  // Copy changed on 2026-08-27 (2c9565b): the empty Nest now teaches the guest
  // link, the one motion that works with zero friends on the platform.
  await expect(page.getByText(/start one and drop the invite link in the group chat/i)).toBeVisible();
  await expect(page.getByRole('button', { name: /start a flock/i })).toBeEnabled();
  await expect(page.getByRole('button', { name: /add friends/i })).toBeEnabled();

  // Messages. An empty list has to say why it is empty and where chats come from.
  await page.getByRole('button', { name: /^Messages(,|$)/ }).click();
  await expect(page.getByText(/no conversations yet/i)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/every flock gets its own chat/i)).toBeVisible();
  await expect(page.getByRole('button', { name: /start a flock/i })).toBeEnabled();

  // Plans.
  await page.getByRole('button', { name: 'Plans', exact: true }).click();
  await expect(page.getByText(/nothing on this day/i)).toBeVisible({ timeout: 15_000 });

  // Discover with location declined, which is the state the app must work in.
  await page.getByRole('button', { name: 'Discover', exact: true }).click();
  await expect(page.getByText(/location is off/i).first()).toBeVisible({ timeout: 20_000 });
  // The claim is unchanged: the empty state says what to do next instead of just being
  // empty.
  await expect(page.getByText(/search (a|any) place by name/i)).toBeVisible();

  // Past flocks is offered from home only once there is history to see.
  await page.getByRole('button', { name: 'Nest', exact: true }).click();
  await expect(page.getByText(/no flocks yet/i)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: /past flocks/i })).toHaveCount(0);

  expect(errors).toEqual([]);
});

test('the first screens carry no em dashes', async ({ page }) => {
  const errors = [];
  failOnPageErrors(page, errors);

  await page.setExtraHTTPHeaders({ 'X-Forwarded-For': clientIp() });
  await page.goto('/app');
  await expect(page.getByRole('heading', { name: /welcome back|plan the night/i })).toBeVisible();
  expect(await page.locator('body').innerText()).not.toContain(EM_DASH);

  await page.getByRole('button', { name: /create an account/i }).click();
  const email = newEmail('emdash');
  await submitSignup(page, { email });
  await expect(page.getByRole('heading', { name: /confirm your email/i })).toBeVisible({ timeout: 20_000 });
  expect(await page.locator('body').innerText()).not.toContain(EM_DASH);

  await page.getByRole('button', { name: /^sign in$/i }).click();
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: /^sign in$/i }).click();
  await expect(page.getByText(/no flocks yet/i)).toBeVisible({ timeout: 25_000 });
  expect(await page.locator('body').innerText()).not.toContain(EM_DASH);

  expect(errors).toEqual([]);
});

test('the two things the first screen offers cannot be done yet, and the app says so', async ({ page }) => {
  // A brand new account is unverified, and both buttons on its empty home screen are on
  // the UNVERIFIED_DENY list in backend/middleware/auth.js.
  const errors = [];
  failOnPageErrors(page, errors);
  await signUpAndSignIn(page, 'gated');

  await page.getByRole('button', { name: /start a flock/i }).first().click();
  await page.locator('#flock-name-input').fill('Taco night');
  // The pause is not padding.
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: /^create flock$/i }).click();

  await expect(page.getByRole('heading', { name: /confirm your email first/i })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/you can start a flock right away/i)).toBeVisible();
  // The sheet said "We sent a link to <address> when you signed up" with "Send the link
  // again" anyway; it says where the link goes now, and asks for it.
  const sheet = page.getByRole('heading', { name: /confirm your email first/i }).locator('..');
  await expect(sheet).toContainText(/the link goes to/i);
  await expect(sheet).not.toContainText(/we sent|when you signed up/i);
  await expect(sheet.getByRole('button', { name: /^send the link$/i })).toBeEnabled();
  await page.getByRole('button', { name: /not now/i }).click();

  // Still on the create screen after the sheet closes, so leave it the way the
  // arrow in its header does.
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.getByText(/no flocks yet/i)).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: /add friends/i }).first().click();
  await page.getByRole('textbox', { name: 'Search by name' }).fill('Ada');
  const addButton = page.getByRole('button', { name: /^add ada/i }).first();
  await expect(addButton).toBeVisible({ timeout: 20_000 });
  await addButton.click();

  await expect(page.getByRole('heading', { name: /confirm your email first/i })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/you can add friends right away/i)).toBeVisible();

  expect(errors).toEqual([]);
});


async function openEditProfile(page) {
  await page.getByRole('button', { name: 'You', exact: true }).click();
  await page.getByRole('button', { name: /edit profile/i }).click();
  await expect(page.getByRole('button', { name: /save changes/i })).toBeVisible({ timeout: 15_000 });
}

test('saving the first profile edit tells the person whether it saved', async ({ page }) => {
  const errors = [];
  failOnPageErrors(page, errors);
  await signUpAndSignIn(page, 'savefeedback');

  let putStatus = null;
  page.on('response', (res) => {
    if (res.url().includes('/api/users/profile') && res.request().method() === 'PUT') putStatus = res.status();
  });

  await openEditProfile(page);
  await page.getByLabel(/display name/i).fill('Ada Renamed');
  await page.getByRole('textbox', { name: 'Current password' }).fill(PASSWORD);
  await page.getByRole('button', { name: /save changes/i }).click();

  // The save really does land, so this is not a failed request being reported
  // badly. It is a successful request being reported not at all.
  await expect.poll(() => putStatus, { timeout: 20_000 }).toBe(200);
  await expect(page.getByText(/updated successfully|saved/i)).toBeVisible({ timeout: 10_000 });

  expect(errors).toEqual([]);
});

test('the profile has no Username field, because there is no column behind one', async ({ page }) => {
  const errors = [];
  failOnPageErrors(page, errors);
  await signUpAndSignIn(page, 'username');

  await openEditProfile(page);
  await expect(page.getByLabel(/username/i)).toHaveCount(0);
  // The fields that actually persist are still here.
  await expect(page.getByLabel(/display name/i)).toBeVisible();
  await expect(page.getByRole('button', { name: /save changes/i })).toBeVisible();

  expect(errors).toEqual([]);
});

test('Try again on the Discover banner answers the tap', async ({ page }) => {
  const errors = [];
  failOnPageErrors(page, errors);
  await signUpAndSignIn(page, 'retry');

  await page.getByRole('button', { name: 'Discover', exact: true }).click();
  await expect(page.getByText(/location is off/i).first()).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(2_000);

  const retry = page.getByRole('button', { name: /try again/i }).first();
  // Everything a person could possibly notice, in one string.
  const observable = async () => JSON.stringify({
    live: (await page.getByRole('status').allInnerTexts()).map(normalise).filter(Boolean).sort(),
    label: normalise(await retry.innerText().catch(() => 'gone')),
    disabled: await retry.isDisabled().catch(() => null),
  });
  const before = await observable();
  await retry.click();

  // One second later, not one frame later.
  await page.waitForTimeout(1_000);
  const after = await observable();
  expect(
    after,
    'a second after tapping Try again, nothing a person can see has changed',
  ).not.toBe(before);

  expect(errors).toEqual([]);
});
