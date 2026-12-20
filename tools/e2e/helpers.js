/* Shared helpers for the end to end specs. */
'use strict';

const { expect } = require('@playwright/test');

const API_BASE = `http://127.0.0.1:${process.env.E2E_API_PORT || 5199}`;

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
  const WEB = `http://127.0.0.1:${process.env.E2E_WEB_PORT || 3199}`;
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
  await page.getByRole('textbox', { name: /password/i }).first().fill('E2eTesting!2026');

  // The birth screen is deliberately neutral: it prints no threshold and caps nothing, so
  // this types a real value rather than picking an option.
  const dob = page.getByRole('textbox', { name: /birth|date/i }).first();
  if (await dob.count()) await dob.fill(adultDob().slice(0, 4));

  await page.getByRole('button', { name: /^create account$/i }).click();
  return { email, name, offences };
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

module.exports = { API_BASE, newEmail, randomTag, adultDob, signUp, expectToast, pinToLocalApi, failOnPageErrors };
