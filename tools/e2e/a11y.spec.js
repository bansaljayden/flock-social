'use strict';

const { test, expect } = require('@playwright/test');
const { randomTag, newPerson, createFlockNamed } = require('./helpers');

// The one question every test below asks the page, in the page.

/** Everything the browser will put focus on, and whether the eye can find it. */
const FOCUSABLE_PROBE = `(() => {
  const SEL = ['a[href]','button:not([disabled])','input:not([disabled]):not([type=hidden])',
    'select:not([disabled])','textarea:not([disabled])','[tabindex]:not([tabindex="-1"])',
    '[contenteditable="true"]'].join(',');
  const named = (el) => (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || '')
    .replace(/\\s+/g, ' ').trim().slice(0, 60);
  const rows = [];
  for (const el of document.querySelectorAll(SEL)) {
    const cs = getComputedStyle(el);
    const box = el.offsetWidth || el.offsetHeight || el.getClientRects().length;
    // Not rendered at all, or hidden: the browser refuses focus. Correct, and
    // therefore not this probe's business.
    if (!box || cs.visibility === 'hidden' || cs.visibility === 'collapse' || cs.display === 'none') continue;
    const r = el.getBoundingClientRect();
    let clipped = false, clipper = '', checkX = true, checkY = true;
    let p = el.parentElement;
    while (p && p !== document.documentElement && (checkX || checkY)) {
      const pcs = getComputedStyle(p);
      const pr = p.getBoundingClientRect();
      if (/auto|scroll/.test(pcs.overflowY)) checkY = false;
      if (/auto|scroll/.test(pcs.overflowX)) checkX = false;
      const cutX = checkX && /hidden|clip/.test(pcs.overflowX) && (r.right <= pr.left + 0.5 || r.left >= pr.right - 0.5);
      const cutY = checkY && /hidden|clip/.test(pcs.overflowY) && (r.bottom <= pr.top + 0.5 || r.top >= pr.bottom - 0.5);
      if (cutX || cutY) {
        clipped = true;
        clipper = p.tagName + ' ' + Math.round(pr.width) + 'x' + Math.round(pr.height);
        break;
      }
      p = p.parentElement;
    }
    rows.push({ tag: el.tagName.toLowerCase(), name: named(el), clipped, clipper,
      w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.left), y: Math.round(r.top) });
  }
  return rows;
})()`;

/** Names of controls the browser WILL focus, hidden or not. */
async function focusableNames(page) {
  const rows = await page.evaluate(FOCUSABLE_PROBE);
  return rows.map((r) => r.name);
}

/** Anything focusable that is painted inside a container clipping it to nothing. */
async function invisibleTabStops(page) {
  const rows = await page.evaluate(FOCUSABLE_PROBE);
  return rows.filter((r) => r.clipped)
    .map((r) => `<${r.tag}> "${r.name}" ${r.w}x${r.h} at ${r.x},${r.y} inside ${r.clipper}`);
}

/** Walk Tab n times and report where focus landed, with visibility. */
async function tabWalk(page, steps) {
  await page.evaluate('if (document.activeElement && document.activeElement.blur) document.activeElement.blur();');
  const seen = [];
  for (let i = 0; i < steps; i += 1) {
    await page.keyboard.press('Tab');
    seen.push(await page.evaluate(`(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return { name: '(body)', onScreen: true };
      const r = el.getBoundingClientRect();
      return {
        name: (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || '')
          .replace(/\\s+/g, ' ').trim().slice(0, 60),
        onScreen: r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0
          && r.left < window.innerWidth && r.top < window.innerHeight,
      };
    })()`));
  }
  return seen;
}

// Three of the tiles behind the flock chat's "+".
const CHAT_PLUS_UNIQUE = ['Vote on a venue', 'Search chat', 'Cash pool'];
const DISCOVER_NAV = ['Recenter the map on me', 'Events', 'Friends'];

/**
 * The collapsing container a given control sits in, and the visibility of every control
 * inside it.
 */
async function collapsedGroupOf(page, anchorLabel) {
  return page.evaluate(`(() => {
    const anchor = document.querySelector('button[aria-label=' + JSON.stringify(${JSON.stringify(anchorLabel)}) + ']');
    if (!anchor) return { found: false };
    const group = anchor.parentElement;
    const buttons = Array.from(group.querySelectorAll('button')).map((b) => ({
      name: b.getAttribute('aria-label') || (b.textContent || '').trim().slice(0, 30),
      vis: getComputedStyle(b).visibility,
    }));
    return { found: true, vis: getComputedStyle(group).visibility, buttons };
  })()`);
}

/** The tiles inside the composer's plus sheet, and whether the sheet is there. */
async function plusSheetTiles(page) {
  return page.evaluate(`(() => {
    const sheet = document.querySelector('[data-testid="composer-plus-sheet"]');
    if (!sheet) return { mounted: false, tiles: [] };
    const tiles = Array.from(sheet.querySelectorAll('button')).map((b) => ({
      name: (b.getAttribute('aria-label') || b.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 30),
      vis: getComputedStyle(b).visibility,
    }));
    return { mounted: true, tiles };
  })()`);
}

test("the flock chat keeps the plus sheet's controls out of the keyboard until it is open", async ({ browser }) => {
  test.setTimeout(150_000);
  const me = await newPerson(browser, 'a11y', 'Wren');
  const page = me.page;
  await createFlockNamed(page, `Plus Sheet ${randomTag(4)}`);
  await page.waitForTimeout(1200);

  // Not mounted, not hidden, and the distinction is the whole test.
  const shut = await plusSheetTiles(page);
  expect(shut.mounted, 'the plus sheet is in the DOM while it is closed').toBe(false);

  const closed = await focusableNames(page);
  for (const label of CHAT_PLUS_UNIQUE) {
    expect(closed, `"${label}" is focusable while the plus sheet is closed`).not.toContain(label);
  }
  // The door itself is reachable, which is the other half: hiding the controls
  // by removing the way to them would "pass" the line above.
  expect(closed).toContain('More to send');

  // And nothing else on this screen is a tab stop the eye cannot find.
  expect(await invisibleTabStops(page)).toEqual([]);

  // Tab from the top of the screen never reaches them either, and never lands
  // anywhere off screen.
  const walk = await tabWalk(page, 14);
  for (const stop of walk) {
    expect(CHAT_PLUS_UNIQUE, `Tab landed on the closed sheet's "${stop.name}"`).not.toContain(stop.name);
    expect(stop.onScreen, `Tab landed off screen on "${stop.name}"`).toBe(true);
  }

  // Opening it puts every one of them back, which is the other half of the fix: dropping
  // them permanently would "pass" this test and break the product.
  await page.getByRole('button', { name: 'More to send', exact: true }).click();
  await page.waitForTimeout(700);
  const open = await plusSheetTiles(page);
  expect(open.mounted, 'the plus sheet did not open').toBe(true);
  expect(open.tiles.length).toBeGreaterThanOrEqual(4);
  for (const t of open.tiles) {
    expect(t.vis, `"${t.name}" is unreachable even with the sheet open`).not.toBe('hidden');
  }
  const opened = await focusableNames(page);
  for (const label of CHAT_PLUS_UNIQUE) {
    expect(opened, `"${label}" is unreachable even with the sheet open`).toContain(label);
  }
  // The sheet scrolls inside its own maximum height, so it owns an `overflow` of its own
  // and can clip its last row out of sight while leaving it focusable.
  expect(await invisibleTabStops(page)).toEqual([]);
  await me.context.close();
});

// Match the label as a prefix, for every tab, so the same thing on any other tab is a
// passing test and not a hang.
const tabName = (label) => new RegExp(`^${label}(,|$)`);

test('Discover hides its collapsed nav and its closed events panel from the keyboard', async ({ browser }) => {
  test.setTimeout(150_000);
  const me = await newPerson(browser, 'a11y', 'Robin');
  const page = me.page;

  await page.getByRole('navigation', { name: 'Main' })
    .getByRole('button', { name: tabName('Discover') }).click();
  // The map and its "we could not place you" path both settle inside this.
  await page.waitForTimeout(2500);

  const collapsed = await focusableNames(page);
  for (const label of DISCOVER_NAV) {
    expect(collapsed, `"${label}" is focusable while the Discover nav is collapsed`).not.toContain(label);
  }
  // The events panel is parked off the right edge at translateX(100%). Its own
  // back arrow and its search box must not be reachable from the map.
  expect(collapsed, 'the closed events panel is still in the tab order').not.toContain('Search events');

  expect(await invisibleTabStops(page)).toEqual([]);

  const walk = await tabWalk(page, 14);
  for (const stop of walk) {
    expect(DISCOVER_NAV, `Tab landed on the collapsed "${stop.name}"`).not.toContain(stop.name);
    expect(stop.onScreen, `Tab landed off screen on "${stop.name}"`).toBe(true);
  }

  await page.getByRole('button', { name: 'Events and friends', exact: true }).click();
  await page.waitForTimeout(700);
  const opened = await focusableNames(page);
  for (const label of DISCOVER_NAV) {
    expect(opened, `"${label}" is unreachable even with the nav open`).toContain(label);
  }

  await page.getByRole('navigation', { name: 'Main' })
    .getByRole('button', { name: tabName('Messages') }).click();
  await page.waitForTimeout(1500);
  const elsewhere = await focusableNames(page);
  for (const label of DISCOVER_NAV) {
    expect(elsewhere, `Discover's "${label}" leaked into the Messages tab`).not.toContain(label);
  }
  expect(await invisibleTabStops(page)).toEqual([]);
  await me.context.close();
});

test('a sheet takes focus, traps Tab, closes on Escape and hands focus back to something visible', async ({ browser }) => {
  test.setTimeout(150_000);
  const me = await newPerson(browser, 'a11y', 'Lark');
  const page = me.page;
  await createFlockNamed(page, `Sheet Focus ${randomTag(4)}`);
  await page.waitForTimeout(1200);

  // Reach the vote sheet the way somebody with no pointer does: Tab to the plus at the
  // end of the composer, open it with a key, Tab to the control, open it with a key.
  await page.evaluate('if (document.activeElement && document.activeElement.blur) document.activeElement.blur();');
  // Matched on the accessible name, not on aria-label alone.
  const reach = async (label) => {
    for (let i = 0; i < 30; i += 1) {
      await page.keyboard.press('Tab');
      const at = await page.evaluate(`(() => {
        const el = document.activeElement;
        if (!el) return '';
        return (el.getAttribute('aria-label') || el.textContent || '').replace(/\\s+/g, ' ').trim();
      })()`);
      if (at === label) return true;
    }
    return false;
  };
  expect(await reach('More to send'), "Tab never reached the composer's plus button").toBe(true);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(600);
  expect(await reach('Vote on a venue'), 'Tab never reached the vote tile once the plus sheet was open').toBe(true);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(900);

  // The sheet is a dialog with a name, and focus is inside it.
  const opened = await page.evaluate(`(() => {
    const el = document.activeElement;
    const dlg = el && el.closest ? el.closest('[role="dialog"]') : null;
    return { inDialog: !!dlg, label: dlg && dlg.getAttribute('aria-label'), modal: dlg && dlg.getAttribute('aria-modal') };
  })()`);
  expect(opened.inDialog, 'opening the vote sheet left focus outside it').toBe(true);
  expect(opened.label).toBe('Vote on a venue');
  expect(opened.modal).toBe('true');

  // Tab stays inside for a full lap and more.
  for (let i = 0; i < 12; i += 1) {
    await page.keyboard.press('Tab');
    const inside = await page.evaluate(`!!(document.activeElement && document.activeElement.closest && document.activeElement.closest('[role="dialog"]'))`);
    expect(inside, `Tab escaped the vote sheet on press ${i + 1}`).toBe(true);
  }

  await page.keyboard.press('Escape');
  await page.waitForTimeout(700);

  // Closed, and focus is on something a sighted keyboard user can see.
  const after = await page.evaluate(`(() => {
    // THE VOTE SHEET, not every dialog on the page. The analytics consent
    // banner is a role="dialog" of its own and used to sit on every signed-in
    // screen until somebody answered it, so a bare count was never 0: this
    // read "Escape did not close the vote sheet" about a chat that had closed
    // it perfectly. The app no longer mounts that banner at all, but naming
    // the sheet is the stricter claim anyway, because a count can also fall to
    // zero because the wrong thing closed.
    const dialogs = document.querySelectorAll('[role="dialog"][aria-label="Vote on a venue"]').length;
    const el = document.activeElement;
    if (!el || el === document.body) return { dialogs, name: '(body)', onScreen: false, vis: 'n/a' };
    const r = el.getBoundingClientRect();
    return {
      dialogs,
      name: (el.getAttribute('aria-label') || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 40),
      onScreen: r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0
        && r.left < window.innerWidth && r.top < window.innerHeight,
      vis: getComputedStyle(el).visibility,
    };
  })()`);
  expect(after.dialogs, 'Escape did not close the vote sheet').toBe(0);
  expect(after.name, 'closing the sheet dropped focus on the document body').not.toBe('(body)');
  expect(after.vis).toBe('visible');
  expect(after.onScreen, `focus came back to "${after.name}", which is off screen`).toBe(true);
  await me.context.close();
});

test('no screen in the core loop has a tab stop the eye cannot find', async ({ browser }) => {
  test.setTimeout(200_000);
  const me = await newPerson(browser, 'a11y', 'Finch');
  const page = me.page;
  const nav = () => page.getByRole('navigation', { name: 'Main' });

  const check = async (label) => {
    const bad = await invisibleTabStops(page);
    expect(bad, `${label} has focusable controls clipped out of sight`).toEqual([]);
  };

  await check('Nest');

  for (const tab of ['Discover', 'Plans', 'Messages', 'You']) {
    await nav().getByRole('button', { name: tabName(tab) }).click();
    await page.waitForTimeout(tab === 'Discover' ? 2500 : 1500);
    await check(tab);
  }

  await nav().getByRole('button', { name: tabName('Nest') }).click();
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: /start a flock/i }).first().click();
  await expect(page.getByRole('heading', { name: /start a flock/i })).toBeVisible();
  await check('Start a flock');

  const flockName = `Sweep ${randomTag(4)}`;
  await page.getByLabel(/what.s the plan/i).fill(flockName);
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: /create flock/i }).click();
  // The share step is a screen of the core loop too, and it is the one every
  // new flock passes through, so it gets swept before "Not now" goes past it.
  await expect(page.getByRole('heading', { name: `${flockName} is made.`, exact: true }))
    .toBeVisible({ timeout: 25_000 });
  await check('The share step');
  await page.getByRole('button', { name: /^not now$/i }).click();
  await expect(page.getByRole('button', { name: 'Open the plan' }))
    .toContainText(flockName, { timeout: 25_000 });
  await page.waitForTimeout(1500);
  await check('Flock chat');

  // The five controls the header used to carry are behind this now.
  await page.getByRole('button', { name: 'More to send', exact: true }).click();
  await page.waitForTimeout(700);
  await check('Flock chat, plus sheet open');
  await me.context.close();
});
