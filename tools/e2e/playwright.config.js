/* Playwright config for the local end to end stack.
 *
 * Restart stack.js before a full run: some specs read rows an earlier run leaves behind.
 * page.waitForFunction cannot run here (the page's CSP refuses eval); poll page.evaluate.
 * Look for a toast inside getByRole('status'), or text already on screen answers for it. */
'use strict';

const { defineConfig, devices } = require('@playwright/test');
const { zoneForLocalHour } = require('./clock');

const WEB_PORT = Number(process.env.E2E_WEB_PORT || 3199);

// E2E_LOCAL_HOUR=22 runs every spec at 22:xx local, in the dark night theme, whatever the
// time on this machine; 13 runs them by day (see clock.js).
const LOCAL_HOUR = process.env.E2E_LOCAL_HOUR;
const PINNED_ZONE = LOCAL_HOUR === undefined || LOCAL_HOUR === '' ? null : zoneForLocalHour(Number(LOCAL_HOUR));

module.exports = defineConfig({
  testDir: __dirname,
  testMatch: '**/*.spec.js',

  // Specs share one database, so they must not share one ACCOUNT.
  fullyParallel: true,
  workers: 2,

  // A flake that passes on retry is a flake nobody fixes. This suite exists to
  // find real breakage, so a failure stays a failure.
  retries: 0,

  timeout: 45_000,
  expect: { timeout: 10_000 },

  reporter: [['list'], ['json', { outputFile: require('path').join(__dirname, 'results.json') }]],

  use: {
    baseURL: `http://127.0.0.1:${WEB_PORT}`,
    // A phone, because that is what Flock is. Several defects only exist at
    // 390 wide, and every screen has to fit from 320 to 390.
    ...devices['iPhone 13'],
    // Deny by default. The app must work for somebody who says no, and a
    // granted permission would hide exactly the paths worth testing.
    permissions: [],
    // The page itself held 55 frames a second.
    trace: process.env.E2E_TRACE ? 'retain-on-failure' : 'off',
    screenshot: 'only-on-failure',
    video: 'off',
  },

  projects: [
    { name: 'phone', use: { ...devices['iPhone 13'], ...(PINNED_ZONE ? { timezoneId: PINNED_ZONE } : {}) } },
  ],
});
