/* SMALL PHONE: 320 by 568 with very long names. Words may end in "…", but none may be cut off
   without one or run off the side of the screen, and no screen may be able to slide sideways. */
'use strict';

const path = require('path');
const { createRequire } = require('module');
const { test, expect } = require('@playwright/test');
const { signUp, failOnPageErrors, newEmail, randomTag } = require('./helpers');

const { Client } = createRequire(path.join(__dirname, '..', '..', 'backend', 'package.json'))('pg');
const PG_URL = `postgresql://postgres:postgres@127.0.0.1:${process.env.E2E_PG_PORT || 59610}/flock_e2e`;

const TAILS = {
  'long names': ' Featherstonehaughsworth and the Riverside Supper Club',
  'names that are one long word': 'schlegelsteinhausenbergerdorffvoralternwaren',
};

/** A friend, a plan they share, an invitation and a message, every name with the same long end. */
async function seed(email, tail) {
  const client = new Client({ connectionString: PG_URL });
  await client.connect();
  const one = async (sql, values) => (await client.query(sql, values)).rows[0].id;
  try {
    const me = await one('UPDATE users SET email_verified = TRUE, verified_email = email, name = name || $2 WHERE LOWER(email) = LOWER($1) RETURNING id', [email, tail]);
    const friend = await one('INSERT INTO users (email, name, email_verified) VALUES ($1, $2, TRUE) RETURNING id', [newEmail('small'), `Bea${tail}`]);
    await client.query("INSERT INTO friendships (requester_id, addressee_id, status) VALUES ($1, $2, 'accepted')", [friend, me]);
    const plan = (name, owner, days) => one(
      "INSERT INTO flocks (name, creator_id, venue_name, venue_address, event_time, status) VALUES ($1, $2, $3, $4, NOW() + ($5 || ' days')::interval, 'planning') RETURNING id",
      [name + tail, owner, `Copper Finch${tail}`, `400 Main St${tail}, Bethlehem, PA`, String(days)]
    );
    const join = (flock, user, status) => client.query('INSERT INTO flock_members (flock_id, user_id, status) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [flock, user, status]);
    const mine = await plan('Tacos', me, 3);
    await join(mine, me, 'accepted');
    await join(mine, friend, 'accepted');
    const theirs = await plan('Bowling', friend, 5);
    await join(theirs, friend, 'accepted');
    await join(theirs, me, 'invited');
    await client.query('INSERT INTO messages (flock_id, sender_id, message_text) VALUES ($1, $2, $3)', [mine, friend, `https://example.com/${'menu'.repeat(20)}`]);
    await client.query('INSERT INTO direct_messages (sender_id, receiver_id, message_text) VALUES ($1, $2, $3)', [friend, me, `Look: https://example.com/${'table'.repeat(20)}`]);
  } finally {
    await client.end();
  }
}

/** Read in the page: every line of text and every hint that does not fit. */
const misfits = () => {
  const out = [];
  const tidy = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (tidy(n.nodeValue).length < 2 || /^(SCRIPT|STYLE|NOSCRIPT|OPTION|TEXTAREA)$/.test(el.tagName)) continue;
    const range = document.createRange();
    range.selectNodeContents(n);
    const rects = [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1);
    if (!rects.length) continue;
    let left = -Infinity;
    let right = innerWidth;
    let excused = false;
    let floating = false;
    for (let p = el; p !== document.documentElement && !excused; p = p.parentElement) {
      const cs = getComputedStyle(p);
      const clips = cs.overflowX !== 'visible';
      if (cs.visibility === 'hidden' || Number(cs.opacity) < 0.05 || p.getAttribute('aria-hidden') === 'true') excused = true;
      if (clips && (p.clientWidth < 3 || p.clientHeight < 3)) excused = true;
      // An ellipsis works on a box's own text, never on the items of a flex row.
      if (clips && cs.textOverflow === 'ellipsis' && (p === el || !/flex|grid/.test(cs.display))) excused = true;
      if (cs.webkitLineClamp && cs.webkitLineClamp !== 'none') excused = true;
      if (/auto|scroll/.test(cs.overflowX) && p.scrollWidth > p.clientWidth + 1) excused = true;
      if (clips && !(floating && cs.position === 'static')) {
        const box = p.getBoundingClientRect();
        left = Math.max(left, box.left);
        right = Math.min(right, box.right);
      }
      floating = cs.position === 'absolute' || (floating && cs.position === 'static');
      if (cs.position === 'fixed') break;
    }
    if (excused) continue;
    const over = Math.max(Math.max(...rects.map((r) => r.right)) - right, left - Math.min(...rects.map((r) => r.left)));
    if (over > 1.5) out.push(`"${tidy(n.nodeValue).slice(0, 60)}" is cut off by ${Math.round(over)}px`);
  }
  // A hidden box still scrolls when focus moves to something past its edge.
  for (const el of document.querySelectorAll('body *')) {
    if (el.clientWidth < innerWidth * 0.9 || el.scrollWidth <= el.clientWidth + 1) continue;
    const cs = getComputedStyle(el);
    if (cs.overflowX === 'hidden' && cs.visibility !== 'hidden' && cs.textOverflow !== 'ellipsis') {
      out.push(`a box ${el.clientWidth}px wide can slide to ${el.scrollWidth}px: "${tidy(el.textContent).slice(0, 40)}"`);
    }
  }
  const pen = document.createElement('canvas').getContext('2d');
  for (const el of document.querySelectorAll('input[placeholder]')) {
    if (el.value || el.clientWidth < 6) continue;
    const cs = getComputedStyle(el);
    const hint = getComputedStyle(el, '::placeholder');
    pen.font = `${hint.fontWeight} ${hint.fontSize} ${hint.fontFamily}`;
    const room = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const needs = pen.measureText(el.placeholder).width;
    if (needs > room + 2) out.push(`the hint "${el.placeholder}" needs ${Math.round(needs)}px and has ${Math.round(room)}`);
  }
  return out;
};

/** How many months ahead the calendar next needs six rows, the week starting on Sunday. */
const monthsToSixWeeks = (now) => {
  for (let ahead = 0; ; ahead += 1) {
    const first = new Date(now.getFullYear(), now.getMonth() + ahead, 1);
    const days = new Date(now.getFullYear(), now.getMonth() + ahead + 1, 0).getDate();
    if (first.getDay() + days > 35) return ahead;
  }
};

for (const [title, tail] of Object.entries(TAILS)) {
  test(`every main screen fits a 320 wide phone with ${title}`, async ({ browser, contextOptions }) => {
    test.setTimeout(150_000);
    const context = await browser.newContext({ ...contextOptions, viewport: { width: 320, height: 568 } });
    const page = await context.newPage();
    const errors = [];
    failOnPageErrors(page, errors);
    const { email } = await signUp(page, 'small', `Ada ${randomTag(4)}`);
    await expect(page.getByRole('heading', { name: /confirm your email/i })).toBeVisible({ timeout: 25_000 });
    await seed(email, tail);
    await page.goto('/app');

    const nav = page.getByRole('navigation', { name: 'Main' });
    const tab = (label) => nav.getByRole('button', { name: new RegExp(`^${label}(,|$)`) }).click();
    const back = () => page.getByRole('button', { name: /^back/i }).first().click();
    const fits = async (screen, landmark) => {
      await expect(landmark.first()).toBeVisible({ timeout: 25_000 });
      await page.waitForTimeout(500);
      expect(await page.evaluate(misfits), `on ${screen}`).toEqual([]);
    };

    await fits('the Nest', page.getByText(/Copper Finch/));
    await page.getByRole('button', { name: /start a flock/i }).first().click();
    await fits('Start a flock', page.getByLabel(/what.s the plan/i));
    await back();
    await tab('Discover');
    await fits('Discover', page.getByLabel('Search venues'));
    await page.getByRole('button', { name: 'Events and friends' }).click();
    await page.getByRole('button', { name: 'Events', exact: true }).click();
    await fits('Events', page.getByLabel('Search events'));
    await back();
    await page.getByRole('button', { name: 'Events and friends' }).click();
    await page.getByRole('button', { name: 'Friends', exact: true }).click();
    await page.getByLabel('Search people by name').fill('Bea');
    await fits('Find your people', page.getByRole('button', { name: /^About Bea/ }));
    await tab('Plans');
    const add = page.getByRole('button', { name: 'Add', exact: true });
    await fits('Plans', add);
    // Under a month of six weeks, SOS lay over Add and took its tap.
    for (let ahead = 1; ahead <= monthsToSixWeeks(new Date()); ahead += 1) await page.getByRole('button', { name: 'Next month' }).click();
    await add.click({ timeout: 5000 });
    await fits('a new event', page.getByLabel('Event title'));
    await tab('You');
    await fits('You', page.getByText(/edit profile/i));
    await tab('Messages');
    await fits('Messages', page.getByText(/invited by/i));
    await page.getByRole('button', { name: /Look: https/ }).first().click();
    await fits('a direct message', page.getByText(/table/));
    await back();
    await page.getByRole('button', { name: /Tacos/ }).first().click();
    await fits('a plan chat', page.getByText(/menu/));
    expect((await page.getByRole('textbox', { name: /^Message Tacos/ }).boundingBox()).height, 'an empty message box is one line').toBeLessThan(50);
    await page.getByRole('button', { name: 'Open the plan' }).click();
    await fits('the plan', page.getByText(/400 Main St/));
    expect(errors).toEqual([]);
    await context.close();
  });
}
