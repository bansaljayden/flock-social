/* Directions offers Apple Maps, driven through the screen. */
'use strict';

const { test, expect } = require('@playwright/test');
const {
  randomTag, withDb, phoneContext, signUpConfirmed, createFlockWith, IN_CHAT,
  failOnPageErrors,
} = require('./helpers');

const FLOCK_NAME = 'Map Night';
const VENUE = {
  id: 'ChIJwrenRoomMapsTest01',
  name: 'The Wren Room',
  address: '12 Aviary Lane, Bethlehem, PA 18015',
  lat: 40.6112,
  lng: -75.3746,
  googleUrl: 'https://maps.google.com/?cid=4242',
};

async function newSignedInPhone(browser, name, errors) {
  const context = await phoneContext(browser);
  const page = await context.newPage();
  failOnPageErrors(page, errors);
  const account = await signUpConfirmed(page, 'maps', name);
  return { context, page, account };
}

// The page a choice opens, answered locally.
async function nextMapPage(context, choose) {
  const opened = context.waitForEvent('page');
  await choose();
  const map = await opened;
  await map.waitForLoadState('domcontentloaded');
  const url = map.url();
  await map.close();
  return url;
}

test('a plan and its venue card each offer Apple Maps, first on an iPhone', async ({ browser }) => {
  test.setTimeout(300_000);
  const errors = [];
  const tag = randomTag(5);
  const names = [`Mara ${tag}`, `Ned ${tag}`, `Ola ${tag}`];
  const host = await newSignedInPhone(browser, names[0], errors);
  for (const name of names.slice(1)) {
    const other = await newSignedInPhone(browser, name, errors);
    await other.context.close();
  }
  await createFlockWith(host.page, FLOCK_NAME, names.slice(1));

  await withDb(async (c) => {
    const flockId = (await c.query('SELECT id FROM flocks WHERE creator_id = $1 ORDER BY id DESC LIMIT 1', [host.account.id])).rows[0].id;
    await c.query(
      'UPDATE flocks SET venue_name = $2, venue_address = $3, venue_id = $4, venue_latitude = $5, venue_longitude = $6 WHERE id = $1',
      [flockId, VENUE.name, VENUE.address, VENUE.id, VENUE.lat, VENUE.lng],
    );
  });

  // Nothing leaves the machine: both map hosts are answered here.
  await host.context.route(/^https:\/\/(maps\.apple\.com|maps\.google\.com|www\.google\.com)\//, (route) => route.fulfill({
    status: 200, contentType: 'text/html', body: '<!doctype html><title>map</title>',
  }));
  await host.page.route((url) => url.pathname === '/api/venues/details', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      venue: {
        place_id: VENUE.id,
        name: VENUE.name,
        formatted_address: VENUE.address,
        rating: 4.6,
        user_ratings_total: 12,
        photos: [],
        photo_url: null,
        types: ['bar'],
        location: { latitude: VENUE.lat, longitude: VENUE.lng },
        google_maps_url: VENUE.googleUrl,
      },
    }),
  }));

  // The venue sheet waits for its crowd reading as well as the details, and
  // with no BestTime key here that read can take a while: answered as none.
  await host.page.route((url) => url.pathname.startsWith('/api/crowd/'), (route) => route.fulfill({
    status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'No crowd data for this venue' }),
  }));

  // Reload so the plan is read with its venue, then open it.
  await host.page.reload();
  await host.page.getByRole('button', { name: /^Messages(,|$)/ }).click();
  await host.page.getByRole('button', { name: new RegExp(FLOCK_NAME) }).first().click();
  await expect(IN_CHAT(host.page)).toBeVisible({ timeout: 25_000 });
  await host.page.getByRole('button', { name: 'Open the plan' }).click();
  await expect(host.page.getByRole('heading', { name: VENUE.name })).toBeVisible({ timeout: 25_000 });

  // A plan's Directions: Apple Maps first on an iPhone, then Google Maps.
  const chooser = host.page.getByRole('dialog', { name: 'Open in a maps app' });
  await host.page.getByRole('button', { name: /^directions$/i }).click();
  await expect(chooser).toBeVisible();
  await expect(chooser.getByRole('button')).toHaveText(['Apple Maps', 'Google Maps', 'Cancel']);
  expect(await nextMapPage(host.context, () => chooser.getByRole('button', { name: 'Apple Maps' }).click()))
    .toBe('https://maps.apple.com/?ll=40.6112,-75.3746&q=The%20Wren%20Room');
  await expect(chooser).toBeHidden();

  await host.page.getByRole('button', { name: /^directions$/i }).click();
  expect(await nextMapPage(host.context, () => chooser.getByRole('button', { name: 'Google Maps' }).click()))
    .toBe(`https://www.google.com/maps/search/?api=1&query=The%20Wren%20Room&query_place_id=${VENUE.id}`);

  // The venue card's Get Directions, on top of the venue sheet.
  await host.page.getByRole('button', { name: /^details$/i }).click();
  const getDirections = host.page.getByRole('button', { name: /get directions/i });
  await expect(getDirections).toBeVisible({ timeout: 25_000 });
  await expect(host.page.getByText('Loading details...')).toBeHidden({ timeout: 25_000 });

  // Escape and a tap outside each close the chooser and leave the venue sheet.
  await getDirections.click();
  await expect(chooser).toBeVisible();
  await host.page.keyboard.press('Escape');
  await expect(chooser).toBeHidden();
  await expect(getDirections).toBeVisible();
  await getDirections.click();
  await expect(chooser).toBeVisible();
  await host.page.mouse.click(20, 20);
  await expect(chooser).toBeHidden();
  await expect(getDirections).toBeVisible();

  await getDirections.click();
  expect(await nextMapPage(host.context, () => chooser.getByRole('button', { name: 'Apple Maps' }).click()))
    .toBe('https://maps.apple.com/?ll=40.6112,-75.3746&q=The%20Wren%20Room');
  await getDirections.click();
  expect(await nextMapPage(host.context, () => chooser.getByRole('button', { name: 'Google Maps' }).click()))
    .toBe(VENUE.googleUrl);

  expect(errors).toEqual([]);
  await host.context.close();
});
