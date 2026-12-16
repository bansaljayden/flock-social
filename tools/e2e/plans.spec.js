/* Plans, and the fields an iPhone's keyboard used to cover.
 *
 * Add on Plans opened a form below the bottom of a phone screen, so the tap
 * looked dead. And the app's web view does not shrink for the keyboard
 * (capacitor.config.ts, resize: 'none'), so a field low on a screen stayed
 * behind the keys. No browser raises an iPhone's keyboard, so the keys here
 * are the plugin's own event, at an iPhone's height.
 */
'use strict';

const { test, expect } = require('@playwright/test');
const { signUp, failOnPageErrors, randomTag } = require('./helpers');

const KEYS = 336;

async function land(page, tag) {
  const errors = [];
  failOnPageErrors(page, errors);
  await signUp(page, tag);
  await page.getByRole('button', { name: /confirm later/i }).click({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Plans', exact: true })).toBeVisible({ timeout: 30_000 });
  return errors;
}

async function raiseKeys(page, field) {
  await field.focus();
  await page.evaluate((height) => {
    const e = new Event('keyboardWillShow');
    e.keyboardHeight = height;
    window.dispatchEvent(e);
  }, KEYS);
  await page.waitForTimeout(500);
}

/** Above the keys, and really there: nothing is drawn over its middle. */
async function expectAboveKeys(page, locator) {
  const box = await locator.boundingBox();
  const height = page.viewportSize().height;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(height - KEYS);
  expect(await locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return el === top || el.contains(top);
  })).toBe(true);
}

test('Add on Plans shows its form, and what is added is listed in time order', async ({ page }) => {
  const errors = await land(page, 'plansadd');
  await page.getByRole('button', { name: 'Plans', exact: true }).click();
  // Next month, so nothing here depends on the hour the suite runs at.
  await page.getByRole('button', { name: 'Next month' }).click();
  await page.getByRole('button', { name: '10', exact: true }).click();

  const tag = randomTag(5);
  const add = async (title, time) => {
    await page.getByRole('button', { name: 'Add', exact: true }).first().click();
    const field = page.getByRole('textbox', { name: 'Event title' });
    await expect(field).toBeInViewport();
    await field.fill(title);
    await page.getByLabel('Time', { exact: true }).fill(time);
    await page.getByRole('button', { name: 'Add', exact: true }).last().click();
    await expect(page.getByRole('button', { name: `Remove ${title}` })).toHaveCount(1);
  };
  await add(`Late ${tag}`, '21:00');
  await add(`Early ${tag}`, '18:30');

  const listed = () => page.getByRole('button', { name: /^Remove / })
    .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')));
  expect(await listed()).toEqual([`Remove Early ${tag}`, `Remove Late ${tag}`]);
  expect(errors).toEqual([]);
});

test('the keyboard does not cover the Plans form', async ({ page }) => {
  const errors = await land(page, 'planskeys');
  await page.getByRole('button', { name: 'Plans', exact: true }).click();
  await page.getByRole('button', { name: 'Add', exact: true }).first().click();
  const venue = page.getByRole('textbox', { name: 'Venue (optional)' });
  await raiseKeys(page, venue);
  await expectAboveKeys(page, venue);
  expect(errors).toEqual([]);
});

test('the keyboard does not cover the people search on Start a flock', async ({ page }) => {
  const errors = await land(page, 'createkeys');
  await page.getByRole('button', { name: /start a flock/i }).first().click();
  const search = page.getByRole('textbox', { name: 'Search people by name' });
  await raiseKeys(page, search);
  await search.fill(`zz${randomTag(5)}`);
  const nobody = page.getByText('Nobody by that name');
  await expect(nobody).toBeVisible();
  await expectAboveKeys(page, search);
  await expectAboveKeys(page, nobody);
  expect(errors).toEqual([]);
});

test('the keyboard does not cover deleting an account', async ({ page }) => {
  const errors = await land(page, 'deletekeys');
  await page.getByRole('button', { name: 'You', exact: true }).click();
  await page.getByRole('button', { name: 'Delete account', exact: true }).click();
  const word = page.getByRole('textbox', { name: 'Type DELETE to confirm' });
  await raiseKeys(page, word);
  await expectAboveKeys(page, word);
  await expectAboveKeys(page, page.getByRole('button', { name: 'Delete account, permanently' }));
  expect(errors).toEqual([]);
});
