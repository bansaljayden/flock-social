/* Add on Plans opened a form below the bottom of a phone screen, so the tap looked dead. */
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

test('an event on Plans can be changed, and a save that fails keeps what was typed', async ({ page }) => {
  const errors = await land(page, 'plansedit');
  const plans = page.getByRole('button', { name: 'Plans', exact: true });
  const nextMonth = async () => {
    await plans.click();
    await page.getByRole('button', { name: 'Next month' }).click();
  };
  await nextMonth();
  await page.getByRole('button', { name: '10', exact: true }).click();

  const tag = randomTag(5);
  await page.getByRole('button', { name: 'Add', exact: true }).first().click();
  await page.getByRole('textbox', { name: 'Event title' }).fill(`Dinner ${tag}`);
  await page.getByLabel('Time', { exact: true }).fill('18:30');
  await page.getByRole('button', { name: 'Dining', exact: true }).click();
  await page.getByRole('button', { name: 'Add', exact: true }).last().click();

  await page.getByRole('button', { name: `Edit Dinner ${tag}` }).click();
  const title = page.getByRole('textbox', { name: 'Event title' });
  await expect(title).toHaveValue(`Dinner ${tag}`);
  await expect(page.getByLabel('Time', { exact: true })).toHaveValue('18:30');
  await expect(page.getByRole('button', { name: 'Dining', exact: true })).toHaveAttribute('aria-pressed', 'true');

  await title.fill(`Late dinner ${tag}`);
  await page.getByRole('textbox', { name: 'Venue (optional)' }).fill('The corner table');
  await page.getByLabel('Time', { exact: true }).fill('20:45');
  await page.getByRole('button', { name: /^12(,|$)/ }).click();
  await expect(page.getByLabel('Day', { exact: true })).toHaveValue(/-12$/);

  const saves = (url) => /^\/api\/calendar\/\d+$/.test(url.pathname);
  await page.route(saves, (route) => route.abort('connectionrefused'));
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText("That change didn't save.")).toBeVisible();
  await expect(title).toHaveValue(`Late dinner ${tag}`);
  await page.unroute(saves);
  await page.getByRole('button', { name: 'Save', exact: true }).click();

  const moved = page.getByRole('button', { name: `Edit Late dinner ${tag}` });
  await expect(moved).toBeVisible();
  await expect(title).toHaveCount(0);

  await page.reload();
  await nextMonth();
  await page.getByRole('button', { name: /^12, has plans/ }).click();
  await expect(moved).toBeVisible();
  await expect(page.getByText(/8:45.PM/).first()).toBeVisible();
  await expect(page.getByText('The corner table').first()).toBeVisible();
  await page.getByRole('button', { name: /^10(,|$)/ }).click();
  await expect(moved).toHaveCount(0);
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
