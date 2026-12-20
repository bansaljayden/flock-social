/** record-beats.mjs — film the product doing the thing, against real data. */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const API_ORIGIN = 'http://127.0.0.1:5210';
const WEB_ORIGIN = 'http://127.0.0.1:3410';
const PASSWORD = 'Screenshot1';
const CAMERA = 'maya@shots.flock.local';
const OWNER = 'owner@shots.flock.local';

/* The handset's own insets, in CSS pixels. */
const SAFE_TOP = 62;
const SAFE_BOTTOM = 34;

const arg = (name, fallback = null) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const OUT_DIR = path.resolve(arg('out', path.join(process.cwd(), 'beat-footage')));
const ONLY = (arg('only') || '').split(',').map((s) => s.trim()).filter(Boolean);

const log = (m) => console.log(`[beats] ${m}`);
const die = (m) => { console.error(`[beats] FATAL: ${m}`); process.exit(1); };

/* The stack is somebody else's process. Say so plainly rather than failing
   thirty seconds later inside Playwright, naming the wrong thing. */
async function assertStackUp() {
  for (const [what, url] of [['API', `${API_ORIGIN}/api/health`], ['web', `${WEB_ORIGIN}/app`]]) {
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(String(r.status));
    } catch (err) {
      die(`${what} is not answering at ${url}. Boot the stack with `
        + 'capture-screenshots.mjs --keep-alive first (see this file\'s header).');
    }
  }
}

async function tokenFor(email) {
  const r = await fetch(`${API_ORIGIN}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  if (!r.ok) die(`login failed for ${email}: ${r.status}`);
  const data = await r.json();
  if (!data.token) die(`login for ${email} returned no token`);
  return data.token;
}

const hold = (page, ms) => page.waitForTimeout(ms);

/* A tap the camera can follow. */
async function tap(page, locator, { before = 550, after = 900 } = {}) {
  await hold(page, before);
  await locator.click({ timeout: 20_000 });
  await hold(page, after);
}

/* Frames pulled out alongside the video, one per named moment, so a beat can
   be checked without scrubbing the clip. */
const still = async (page, name) => {
  const dir = path.join(OUT_DIR, 'frames');
  fs.mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, `${name}.png`) });
};

async function openApp(page, { venue = false, chooser = false } = {}) {
  await page.goto(`${WEB_ORIGIN}/app${venue ? '?venue=true' : ''}`, { waitUntil: 'domcontentloaded' });
  if (chooser) {
    // The screen a signed-in account with no mode chosen lands on.
    await page.getByRole('button', { name: /Venue Dashboard/i }).first().waitFor({ timeout: 40_000 });
    const ask = page.locator('.cb-wrap .cb-btn', { hasText: 'No thanks' });
    if (await ask.count()) {
      await ask.first().click();
      await page.locator('.cb-wrap').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
    }
    await hold(page, 1200);
    return;
  }
  if (venue) {
    await page.getByTestId('venue-dashboard-title').waitFor({ timeout: 40_000 });
  } else {
    await page.getByRole('navigation', { name: 'Main' }).waitFor({ timeout: 40_000 });
  }
  // The analytics consent bar is up on a fresh profile and is not in the film.
  const no = page.locator('.cb-wrap .cb-btn', { hasText: 'No thanks' });
  if (await no.count()) {
    await no.first().click();
    await page.locator('.cb-wrap').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
  }
  await hold(page, 1400);
}

const openFlock = async (page, name) => {
  const nav = page.getByRole('navigation', { name: 'Main' });
  await tap(page, nav.getByRole('button', { name: /^Messages/ }));
  await tap(page, page.getByRole('button', { name: new RegExp(name) }).filter({ visible: true }).first());
  await page.locator('.chat-composer-field').first().waitFor({ timeout: 25_000 });
  await hold(page, 1200);
};

/* ── The beats ──────────────────────────────────────────────────────────── */

const BEATS = {
  /* Beat 9, filmed after the vote, because that is the order the film runs them in and
     this plan carries both. */
  budget: {
    who: 'camera',
    async drive(page) {
      await openFlock(page, 'Friday Night Crew');
      await still(page, 'budget-1-chat');
      await tap(page, page.getByRole('button', { name: 'Open group cash pool' }).first(), { after: 1600 });
      await still(page, 'budget-2-sheet');
      await hold(page, 1800);
      const lock = page.getByRole('button', { name: /Lock Budget/i }).first();
      if (await lock.count()) {
        await tap(page, lock, { after: 2600 });
        await still(page, 'budget-3-locked');
      } else {
        log('  budget: no Lock Budget control (already settled, or not the creator)');
      }
      await hold(page, 1600);
      /* Back to the chat, where the strip now carries the number rather than a
         count of who is still missing. */
      const close = page.getByRole('button', { name: 'Close' }).first();
      if (await close.count()) await tap(page, close, { after: 1500 });
      await still(page, 'budget-4-strip');
      await hold(page, 1200);
    },
  },

  /* Everyone votes, one place takes it, and locking it in turns the chat from a
     conversation into a place at a time. */
  vote: {
    who: 'camera',
    async drive(page) {
      await openFlock(page, 'Friday Night Crew');
      /* The poll card sits inline in the stream. Scroll it into frame before
         the sheet opens, so the beat can be cut from either. */
      const poll = page.getByText('Where are we going?').first();
      if (await poll.count()) await poll.scrollIntoViewIfNeeded().catch(() => {});
      await hold(page, 1400);
      await still(page, 'vote-1-poll');
      await tap(page, page.getByRole('button', { name: 'Open the venue vote' }).first(), { after: 1800 });
      await still(page, 'vote-2-sheet');
      await hold(page, 2200);
      const lockIn = page.getByRole('button', { name: /^Lock in /i }).first();
      if (await lockIn.count()) {
        await tap(page, lockIn, { after: 3000 });
        await still(page, 'vote-3-locked');
      } else {
        log('  vote: no lock-in control on the sheet');
      }
      await hold(page, 2000);
      await still(page, 'vote-4-chat');
    },
  },

  /* The confirmed plan is the one that offers it, which is why this beat is not on the
     same flock as the two above. */
  bill: {
    who: 'camera',
    async drive(page) {
      /* Shot on a second plan it still reads correctly beat by beat, and the film then
         changes plan twice in thirty seconds under narration about one Friday. */
      await openFlock(page, 'Friday Night Crew');
      await tap(page, page.getByRole('button', { name: 'Open group cash pool' }).first(), { after: 1500 });
      await still(page, 'bill-1-pool');
      await tap(page, page.getByRole('button', { name: /Split the Bill/i }).first(), { after: 1600 });
      await still(page, 'bill-2-form');

      const total = page.locator('input[type="number"]').first();
      await tap(page, total, { after: 400 });
      /* Typed, not filled. A total that appears whole is a screenshot; the
         beat is a person entering it. */
      /* Five people and a number that lands UNDER the group's own published ceiling. */
      await total.type('104.60', { delay: 130 });
      await hold(page, 1100);
      await still(page, 'bill-3-typed');
      await tap(page, page.getByRole('button', { name: '18%', exact: true }).first(), { after: 1300 });
      await still(page, 'bill-4-tipped');
      const create = page.getByRole('button', { name: /Create Split/i }).first();
      if (await create.isDisabled()) {
        log('  bill: Create Split is still disabled after a total and a tip');
      } else {
        await tap(page, create, { after: 3000 });
      }
      const sheet = page.locator('.modal-content').first();
      await sheet.evaluate((el) => { el.scrollTop = el.scrollHeight; });
      await hold(page, 1800);
      await still(page, 'bill-5-created');
      await hold(page, 1400);
      /* Out of the sheet and onto the card the whole flock sees, which is
         where the link to settle up lives. */
      await tap(page, page.getByRole('button', { name: 'Close' }).first(), { after: 1400 });
      const card = page.getByRole('button', { name: /Bill \$.*Open the bill/i }).first();
      if (await card.count()) {
        await tap(page, card, { after: 2400 });
        await still(page, 'bill-6-shares');
        await hold(page, 2000);
      } else {
        log('  bill: no bill card in the chat to open');
        await still(page, 'bill-6-shares');
      }
    },
  },

  /* The sheet here carries the plan's own friends, and the share row above them is the
     second half of the line: a link that wants no account. */
  invite: {
    who: 'camera',
    async drive(page) {
      await openFlock(page, 'Sunday Brunch');
      await tap(page, page.getByRole('button', { name: 'Open the plan' }).first(), { after: 1800 });
      await still(page, 'invite-1-plan');
      await tap(page, page.getByRole('button', { name: 'Invite', exact: true }).first(), { after: 2000 });
      await still(page, 'invite-2-sheet');
      await hold(page, 2200);
      /* The friend the line names, BY NAME. */
      const sheet = page.locator('[role="dialog"]').last();
      /* The name and its own control share a line; that is the thing that identifies the
         row. */
      const adds = sheet.getByRole('button', { name: 'Add' });
      const nameBox = await sheet.getByText('Sam Rivera', { exact: true }).first().boundingBox();
      let add = null;
      let best = Infinity;
      for (let i = 0; i < await adds.count(); i += 1) {
        const box = await adds.nth(i).boundingBox();
        if (!box || !nameBox) continue;
        const gap = Math.abs((box.y + box.height / 2) - (nameBox.y + nameBox.height / 2));
        if (gap < best) { best = gap; add = adds.nth(i); }
      }
      if (add && best < 24) {
        await tap(page, add, { after: 1600 });
        await still(page, 'invite-3-picked');
        // Adding stages the pick; the button under the list is what sends it.
        const send = sheet.getByRole('button', { name: /^Invite \d+ Friend/ }).first();
        if (await send.count()) await tap(page, send, { after: 2600 });
      } else {
        log('  invite: no Add control for the friend the line names');
      }
      await still(page, 'invite-4-sent');
      await hold(page, 2000);
    },
  },

  /* The map, coloured by what the model expects right now. */
  discover: {
    who: 'camera',
    mapDebug: true,
    async drive(page) {
      const nav = page.getByRole('navigation', { name: 'Main' });
      await tap(page, nav.getByRole('button', { name: 'Discover' }), { after: 1000 });
      await page.getByText('Finding venues near you...').waitFor({ state: 'detached', timeout: 90_000 }).catch(() => {});
      await page.locator('.mlb-venue-marker').first().waitFor({ timeout: 90_000 });
      /* MapLibre draws its credit expanded and it reads as a bar of legal text across the
         shot. */
      await page.evaluate(() => {
        document.querySelectorAll('.maplibregl-ctrl-attrib.maplibregl-compact-show')
          .forEach((el) => el.classList.remove('maplibregl-compact-show'));
      }).catch(() => {});
      /* Every pin paints a lettered placeholder first and swaps to the venue's photo when
         it resolves. */
      await page.waitForFunction(
        () => document.querySelectorAll('.mlb-venue-marker img').length > 2,
        { timeout: 60_000 }
      ).catch(() => {});
      /* Jumping to the end of the move with no duration, waiting for the tiles, and
         jumping back leaves them cached, so the move that gets filmed has something to
         draw. */
      const zoom = (z, ms) => page.evaluate(([to, dur]) => {
        const m = window.__flockMapDebug;
        if (m && m.zoomTo) m.zoomTo(to, dur);
      }, [z, ms]).catch(() => {});

      await zoom(14.0, 0);
      await hold(page, 5000);
      await zoom(13.7, 0);
      await hold(page, 2800);

      /* It pulls back, it does not push in, and the reason is a threshold in the basemap
         rather than taste. */
      await still(page, 'discover-1-map');
      await hold(page, 2200);
      await zoom(13.05, 6000);
      await hold(page, 6600);
      await still(page, 'discover-2-wider');
      await hold(page, 2000);
    },
  },

  /* Beat 6. The same places as a list, each carrying the model's number beside
     the star rating it is not. Same paid search as the beat above. */
  list: {
    who: 'camera',
    async drive(page) {
      const nav = page.getByRole('navigation', { name: 'Main' });
      await tap(page, nav.getByRole('button', { name: 'Discover' }), { after: 900 });
      await page.getByText('Finding venues near you...').waitFor({ state: 'detached', timeout: 90_000 }).catch(() => {});
      const search = page.locator('#search-input');
      await search.waitFor({ timeout: 30_000 });
      const batch = page.waitForResponse((r) => r.url().includes('/api/crowd/batch'), { timeout: 120_000 }).catch(() => null);
      await tap(page, search, { after: 300 });
      await search.type('bars', { delay: 160 });
      await batch;
      await hold(page, 1600);
      await tap(page, page.getByText(/See All Results/).first(), { after: 1800 });
      await page.getByLabel(/out of 100/).first().waitFor({ timeout: 60_000 });
      await page.evaluate(() => document.activeElement && document.activeElement.blur());
      await hold(page, 2600);
      await still(page, 'list-1-results');
      // Scrolled slowly, so more than one number passes the camera.
      for (let i = 0; i < 5; i += 1) {
        await page.mouse.wheel(0, 230);
        await hold(page, 820);
      }
      await still(page, 'list-2-scrolled');
      await hold(page, 1800);
    },
  },

  /* The same login the app uses, landing somewhere else entirely, so the beat has to
     START at the chooser rather than inside the dashboard. */
  venue: {
    who: 'owner',
    chooser: true,
    async drive(page) {
      await hold(page, 2600);
      await still(page, 'venue-1-chooser');
      await tap(page, page.getByRole('button', { name: /Venue Dashboard/i }).first(), { after: 1200 });
      await page.getByTestId('venue-dashboard-title').waitFor({ timeout: 40_000 });
      const no = page.locator('.cb-wrap .cb-btn', { hasText: 'No thanks' });
      if (await no.count()) await no.first().click();
      await hold(page, 3400);
      await still(page, 'venue-2-landed');
      await hold(page, 1800);
    },
  },

  /* Four windows in the cut, so four places to stop. */
  tabs: {
    who: 'owner',
    async drive(page) {
      await hold(page, 2000);
      await still(page, 'tabs-1-analytics');
      for (const [label, frame] of [['Promotions', 'tabs-2-promotions'], ['Events', 'tabs-3-events'], ['Reviews', 'tabs-4-reviews']]) {
        await tap(page, page.getByRole('button', { name: label, exact: true }).first(), { after: 2400 });
        await still(page, frame);
        await hold(page, 1200);
      }
    },
  },

  /* Beat 15, and the one the tape never managed at all: an override that overrides. */
  override: {
    who: 'owner',
    /* A live reading expires by itself after ninety minutes, which is longer than a
       second take. */
    async before(tokens) {
      const r = await fetch(`${API_ORIGIN}/api/venue-dashboard/busy-now`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${tokens.owner}` },
      });
      log(`  override: cleared any live reading (${r.status})`);
    },
    async drive(page) {
      const slider = page.locator('input[type="range"]').first();
      await slider.waitFor({ timeout: 20_000 });
      await slider.scrollIntoViewIfNeeded().catch(() => {});
      await hold(page, 1600);
      await still(page, 'override-1-slider');
      const box = await slider.boundingBox();
      if (!box) die('the live-number slider has no box to drag');
      /* Dragged in steps, at thumb speed. One jump to the end point would
         move the handle in a single frame. */
      await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2);
      await page.mouse.down();
      for (let i = 51; i <= 82; i += 1) {
        await page.mouse.move(box.x + box.width * (i / 100), box.y + box.height / 2);
        await page.waitForTimeout(28);
      }
      await page.mouse.up();
      await hold(page, 1400);
      await still(page, 'override-2-dragged');
      await tap(page, page.getByRole('button', { name: /Set live number/i }).first(), { after: 3000 });
      await still(page, 'override-3-live');
      await hold(page, 2200);
    },
  },
};

// The order they change state in. --only picks a subset without reordering it.
// The order the narration runs in: beat 8 is the vote, beat 9 the budget.
const ORDER = ['invite', 'discover', 'list', 'vote', 'budget', 'bill', 'venue', 'tabs', 'override'];

/* NOT Playwright's own recordVideo, and the reason is worth keeping. */
async function startScreencast(context, page, dir) {
  const cdp = await context.newCDPSession(page);
  const frames = [];
  let seq = 0;
  let stopped = false;

  cdp.on('Page.screencastFrame', async (f) => {
    if (!stopped) {
      const file = path.join(dir, `f${String(seq++).padStart(5, '0')}.jpg`);
      fs.writeFileSync(file, Buffer.from(f.data, 'base64'));
      frames.push({ file, t: f.metadata.timestamp });
    }
    /* The acknowledgement is what asks for the next frame. Without it the
       screencast delivers one and stops, which reads as a frozen recording. */
    try { await cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }); } catch (err) { /* closing */ }
  });

  await cdp.send('Page.startScreencast', {
    format: 'jpeg', quality: 92, maxWidth: 1206, maxHeight: 2622, everyNthFrame: 1,
  });

  return {
    frames,
    async stop() {
      stopped = true;
      try { await cdp.send('Page.stopScreencast'); } catch (err) { /* already gone */ }
    },
  };
}

/** Width and height of a captured frame, read from the JPEG itself. */
function frameSize(file) {
  const buf = fs.readFileSync(file);
  for (let i = 2; i + 9 < buf.length;) {
    if (buf[i] !== 0xff) { i += 1; continue; }
    const marker = buf[i + 1];
    // SOF0..SOF15, minus the four that are not frame headers.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return { width: 0, height: 0 };
}

/* The film's own source is CFR and assemble.py retimes every window to the length of its
   line, which a variable rate turns from a calculation into a guess. */
function encodeFrames(cam, out) {
  const { frames } = cam;
  const listFile = path.join(path.dirname(frames[0].file), 'frames.txt');
  const lines = [];
  for (let i = 0; i < frames.length; i += 1) {
    const next = frames[i + 1];
    // The last frame has no successor to end it, so it gets a beat of its own.
    const dur = next ? Math.max(next.t - frames[i].t, 1 / 240) : 0.5;
    lines.push(`file '${frames[i].file.replace(/\\/g, '/')}'`);
    lines.push(`duration ${dur.toFixed(4)}`);
  }
  // concat needs the final file named twice or it drops the last duration.
  lines.push(`file '${frames[frames.length - 1].file.replace(/\\/g, '/')}'`);
  fs.writeFileSync(listFile, `${lines.join('\n')}\n`);

  return new Promise((resolve, reject) => {
    const ff = spawn('ffmpeg', [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'concat', '-safe', '0', '-i', listFile,
      '-vf', 'fps=30', '-c:v', 'libx264', '-crf', '17', '-preset', 'medium',
      '-pix_fmt', 'yuv420p', '-an', '-movflags', '+faststart', out,
    ], { stdio: 'inherit' });
    ff.on('exit', (c) => (c === 0 ? resolve() : reject(new Error(`ffmpeg exited ${c}`))));
    ff.on('error', reject);
  });
}

async function recordBeat(name, beat, browser, tokens) {
  // Anything a beat needs put right before the camera rolls.
  if (beat.before) await beat.before(tokens);
  const raw = path.join(OUT_DIR, '_raw', name);
  fs.mkdirSync(raw, { recursive: true });
  const isOwner = beat.who === 'owner';
  /* A beat that opens on the mode chooser must arrive with no mode chosen,
     which is the one thing the deep link and the stored mode both skip. */
  const onChooser = !!beat.chooser;
  const context = await browser.newContext({
    viewport: { width: 402, height: 874 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    colorScheme: 'light',
    locale: 'en-US',
    timezoneId: 'America/New_York',
    permissions: ['geolocation'],
    geolocation: { latitude: 39.9526, longitude: -75.1652 },
  });
  await context.addInitScript(([jwt, mode, top, bottom, mapDebug]) => {
    localStorage.setItem('flock-theme-mode', 'manual');
    localStorage.setItem('flock-theme', 'light');
    localStorage.setItem('flock_notif_denied', 'true');
    if (mode) localStorage.setItem('flockUserMode', mode);
    if (mode === 'venue') localStorage.setItem('flockVenueOnboardingComplete', 'true');
    localStorage.setItem('flock_user_lat', '39.9526');
    localStorage.setItem('flock_user_lng', '-75.1652');
    localStorage.setItem('flockToken', jwt);
    if (mapDebug) window.__FLOCK_MAP_DEBUG__ = true;
    // The handset's insets, which a browser reports as zero. See the header.
    const el = document.createElement('style');
    el.textContent = `:root{--safe-area-inset-top:${top}px;--safe-area-inset-bottom:${bottom}px;}`;
    const attach = () => document.head && document.head.appendChild(el);
    if (document.head) attach();
    else document.addEventListener('DOMContentLoaded', attach);
  }, [isOwner ? tokens.owner : tokens.camera,
    onChooser ? '' : (isOwner ? 'venue' : 'user'), SAFE_TOP, SAFE_BOTTOM, !!beat.mapDebug]);

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e && e.message).slice(0, 160)));

  const cam = await startScreencast(context, page, raw);
  try {
    await openApp(page, { venue: isOwner && !onChooser, chooser: onChooser });
    await beat.drive(page);
  } finally {
    await cam.stop();
    await context.close();
  }
  if (errors.length) log(`  ${name}: ${errors.length} page error(s), first: ${errors[0]}`);
  if (!cam.frames.length) { log(`  ${name}: no frames captured`); return null; }

  const mp4 = path.join(OUT_DIR, `${name}.mp4`);
  await encodeFrames(cam, mp4);
  const first = frameSize(cam.frames[0].file);
  log(`  ${name}: ${path.basename(mp4)} (${(fs.statSync(mp4).size / 1e6).toFixed(1)} MB, `
    + `${cam.frames.length} frames at ${first.width}x${first.height})`);
  return mp4;
}

async function main() {
  await assertStackUp();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const tokens = { camera: await tokenFor(CAMERA), owner: await tokenFor(OWNER) };
  log(`signed in as ${CAMERA} and ${OWNER}`);

  const names = ORDER.filter((n) => ONLY.length === 0 || ONLY.includes(n));
  if (!names.length) die(`--only matched nothing. Beats: ${ORDER.join(', ')}`);

  /* The flag is what makes the recording full size, and the context option is not. */
  const browser = await chromium.launch({ args: ['--force-device-scale-factor=3'] });
  try {
    for (const name of names) {
      log(`recording ${name}`);
      await recordBeat(name, BEATS[name], browser, tokens);
    }
  } finally {
    await browser.close();
  }
  log(`footage in ${OUT_DIR}`);
}

main().catch((err) => die(err && err.stack ? err.stack : String(err)));
