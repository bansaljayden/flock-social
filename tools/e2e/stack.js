#!/usr/bin/env node
/* A whole Flock, running on this machine, for a browser to actually use.
 *
 * WHY THIS EXISTS RATHER THAN POINTING A BROWSER AT PRODUCTION.
 * backend/.env holds PGHOST=caboose.proxy.rlwy.net, which is the live Railway
 * database. An end to end run against that creates real accounts, real flocks
 * and real messages in production, spends real money on Google Places, Vision
 * and Gemini on every loop, and pollutes the PostHog funnel that is the only
 * instrument for whether the product works. On a product with roughly zero
 * users, that pollution is not noise, it is most of the data.
 *
 * So this boots the real server.js against a throwaway embedded Postgres and
 * serves the real production frontend build against it. Same code, no blast
 * radius, and it can be thrown away and rebuilt in a minute.
 *
 * THE THREE ENVIRONMENT TRAPS, all of which backend/scripts/e2e-local.js hit
 * first and documented:
 *   1. server.js runs dotenv on backend/.env, and dotenv never overrides a
 *      value that is already set. PGHOST is pre-set to empty here so the
 *      production host cannot leak in. server.js has its own quarantine guard
 *      that refuses to boot on a Railway host, and this keeps that guard
 *      looking at the embedded database rather than tripping on the leak.
 *   2. .env sets PGSSLMODE=require for the Railway proxy. Embedded Postgres
 *      speaks no TLS, so the pool dies at the handshake without an override.
 *   3. PostgreSQL 18's default io_method=worker leaves io_worker children alive
 *      forever when a run is killed. sync starts none.
 *
 * AND THE FRONTEND TRAP, which is worse because it fails silently:
 * services/api.js reads `process.env.REACT_APP_API_URL || <the Railway
 * production URL>`. A build made without that variable set is a local looking
 * app talking to production. build.js sets it explicitly and this file refuses
 * to serve a bundle that still names the production host.
 *
 * Usage:
 *   node tools/e2e/build.js     # once, and after any frontend change
 *   node tools/e2e/stack.js     # boots, prints the URL, stays up until stopped
 *   curl -X POST http://127.0.0.1:3199/__stack/stop   # stops it from a script
 *
 * Stop it, do not end it: an ended process leaves its Postgres children and
 * its data folder behind (the note on the stop route says more).
 */
'use strict';

// UTC, before anything reads a Date. Production on Railway runs in UTC, and
// flocks.event_time is a naive TIMESTAMP, so the server's process zone is part
// of the product's behaviour: a UTC process round-trips plan times correctly
// and a local-zone process shifts every plan by its offset. The first run of
// this harness ran in America/New_York and every robot reported plans four
// hours late, which read as the worst defect of the day until the venue agent
// checked what zone Railway actually runs in. The harness's job is to match
// production, not to demonstrate a fragility that is already documented.
process.env.TZ = 'UTC';

const path = require('path');
const fs = require('fs');
const os = require('os');
const { createRequire } = require('module');
const net = require('net');
const { execFileSync } = require('child_process');

// Resolve backend dependencies the way the backend itself would. A plain
// path.join into backend/node_modules assumes nothing was hoisted, and both
// embedded-postgres and express live at the repository root here.
const backendRequire = createRequire(path.join(__dirname, '..', '..', 'backend', 'package.json'));

const REPO = path.resolve(__dirname, '..', '..');
const BACKEND = path.join(REPO, 'backend');
const BUILD_DIR = path.join(REPO, 'tools', 'e2e', 'build');

const PG_PORT = Number(process.env.E2E_PG_PORT || 59610);
const API_PORT = Number(process.env.E2E_API_PORT || 5199);
const WEB_PORT = Number(process.env.E2E_WEB_PORT || 3199);
const API_BASE = `http://127.0.0.1:${API_PORT}`;

// 127.0.0.1 and not localhost, everywhere. Node's fetch can fail localhost on
// the IPv6/IPv4 split even while the server is listening on one of them.
const WEB_BASE = `http://127.0.0.1:${WEB_PORT}`;

function log(msg) { process.stdout.write(`[e2e] ${msg}\n`); }

async function waitFor(fn, ms, what) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if (await fn()) return true; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`timed out waiting for ${what}`);
}

// True when something already listens on 127.0.0.1:port.
function portTaken(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    socket.setTimeout(800);
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('timeout', () => { socket.destroy(); resolve(false); });
    socket.once('error', () => resolve(false));
  });
}

// True when a process with this pid exists.
function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; }
}

// The name of the program running as this pid, or '' when it cannot be read.
function programOf(pid) {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', timeout: 15000, windowsHide: true });
      const m = /^"([^"]+)"/.exec(out.trim());
      return m ? m[1].toLowerCase() : '';
    }
    return execFileSync('ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8', timeout: 15000 }).trim().toLowerCase();
  } catch { return ''; }
}

// Ends every postgres.exe from this repo's embedded binaries whose parent
// process no longer exists, and returns how many. Windows only; one process
// listing, asked for only when the database port is found taken.
function endOrphanedWorkers() {
  const script = [
    '$all = Get-CimInstance Win32_Process',
    '$ids = @{}',
    'foreach ($p in $all) { $ids[[int]$p.ProcessId] = $true }',
    '$n = 0',
    "foreach ($p in ($all | Where-Object { $_.Name -eq 'postgres.exe' })) {",
    // By command line: a worker in this state reports no executable path.
    "  $ours = ([string]$p.CommandLine).Replace('\\', '/').ToLowerInvariant().Contains($env:FLOCK_E2E_PG_BIN)",
    '  if ($ours -and -not $ids.ContainsKey([int]$p.ParentProcessId)) {',
    '    try { Stop-Process -Id $p.ProcessId -Force -Confirm:$false -ErrorAction Stop; $n++ } catch {}',
    '  }',
    '}',
    '"ended=$n"',
  ].join('\n');
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      timeout: 60000,
      windowsHide: true,
      env: {
        ...process.env,
        FLOCK_E2E_PG_BIN: `${path.join(BACKEND, 'node_modules', '@embedded-postgres').replace(/\\/g, '/').toLowerCase()}/`,
      },
    });
    const m = /ended=(\d+)/.exec(out);
    return m ? Number(m[1]) : 0;
  } catch { return 0; }
}

// WHAT AN ENDED RUN LEFT BEHIND. A stack that was ended rather than stopped
// leaves its Postgres running with no parent, still holding the port, and its
// data folder in the temp directory; the next boot then refused to start for
// a port held by nothing anybody could see. Each folder is named for the pid
// of the run that made it, so one whose process is gone belongs to nobody:
// its Postgres (the pid on the first line of postmaster.pid, ended only if
// that pid is a postgres program today) is stopped and the folder removed.
// A pid some other process has since taken keeps its folder; that errs toward
// leaving a folder, never toward removing a live stack's database.
async function clearDeadRuns() {
  let ended = 0;
  for (const name of fs.readdirSync(os.tmpdir())) {
    const made = /^flock-e2e-pg-(\d+)$/.exec(name);
    if (!made || Number(made[1]) === process.pid || pidAlive(Number(made[1]))) continue;
    const dir = path.join(os.tmpdir(), name);
    try {
      const server = Number(fs.readFileSync(path.join(dir, 'postmaster.pid'), 'utf8').split('\n')[0].trim());
      if (Number.isInteger(server) && server > 0 && pidAlive(server) && programOf(server).startsWith('postgres')) {
        process.kill(server);
        ended += 1;
      }
    } catch { /* no server file: it shut down cleanly, or never started */ }
    for (let i = 0; i < 12 && fs.existsSync(dir); i += 1) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* its server is still letting go */ }
      if (fs.existsSync(dir)) await new Promise((r) => setTimeout(r, 250));
    }
  }
  // The harder case, and the usual one on Windows: the server is gone too and
  // ONE OF ITS WORKERS is not, still holding the listening socket it
  // inherited. Nothing names it. postmaster.pid points at a dead process and
  // the port reads as held by a pid that does not exist. What marks it is
  // that it is a postgres.exe out of this repo's own embedded binaries whose
  // parent is gone: a worker of a live server always has that server as its
  // parent, and a live server has the node process that started it.
  if (process.platform === 'win32' && await portTaken(PG_PORT)) ended += endOrphanedWorkers();
  if (ended) {
    log(`stopped ${ended} database process(es) an earlier run left behind`);
    // The port is released a moment after the process goes.
    for (let i = 0; i < 20 && await portTaken(PG_PORT); i += 1) await new Promise((r) => setTimeout(r, 250));
  }
}

async function main() {
  await clearDeadRuns();

  // A stack left running from an earlier run holds these ports, and the next
  // one used to die inside postgres with "could not create any TCP/IP
  // sockets", which names neither the port nor the cause. That earlier stack
  // also still holds its own database, so a run against it is not the fresh
  // one this suite assumes. Say which port is taken and stop.
  const taken = [];
  for (const [name, port] of [['postgres', PG_PORT], ['api', API_PORT], ['web', WEB_PORT]]) {
    if (await portTaken(port)) taken.push(`${name} ${port}`);
  }
  if (taken.length) {
    log(`port already in use: ${taken.join(', ')}. Another stack is probably still running;`);
    log(`stop it (ctrl-c in its window, or: curl -X POST http://127.0.0.1:${WEB_PORT}/__stack/stop) and start again.`);
    process.exit(1);
  }

  if (!fs.existsSync(path.join(BUILD_DIR, 'index.html'))) {
    log('No build found. Run: node tools/e2e/build.js');
    process.exit(1);
  }

  // The refusal that makes the rest of this safe to run unattended: a build made
  // without REACT_APP_API_URL is a local looking app talking to the production
  // database, and it looks completely normal doing it.
  //
  // Asserted as "the local base is present", not "the production host is
  // absent". The production hostname is also the hardcoded Apple Sign-In
  // redirectURI and api.js's own fallback string, so it ships in every bundle
  // regardless and an absence check fails on a correct build. Substitution is
  // the property. The stronger proof is the runtime one in the playwright
  // setup, which watches where the first request actually goes.
  const jsDir = path.join(BUILD_DIR, 'static', 'js');
  const bundles = fs.existsSync(jsDir) ? fs.readdirSync(jsDir).filter((f) => f.endsWith('.js')) : [];
  const pointed = bundles.filter((f) => fs.readFileSync(path.join(jsDir, f), 'utf8').includes(API_BASE));
  if (pointed.length === 0) {
    log('REFUSING TO SERVE: no bundle names the local api, so this build talks to production.');
    log('Rebuild with tools/e2e/build.js, which sets REACT_APP_API_URL.');
    process.exit(1);
  }

  const EP = backendRequire('embedded-postgres');
  const EmbeddedPostgres = EP.default || EP;
  const dataDir = path.join(os.tmpdir(), `flock-e2e-pg-${process.pid}`);

  const pg = new EmbeddedPostgres({
    databaseDir: dataDir,
    user: 'postgres',
    password: 'postgres',
    port: PG_PORT,
    persistent: false,
    postgresFlags: ['-c', 'io_method=sync'],
  });

  log('starting embedded postgres (first run downloads binaries)');
  await pg.initialise();
  await pg.start();
  // CREATE DATABASE by hand, with the encoding forced, rather than
  // pg.createDatabase(). That helper takes only a name, and on Windows initdb
  // defaults the cluster to WIN1252, so the database inherited an encoding in
  // which no emoji can be stored: through the API, reacting with a heart was a
  // 500 while a plain x was a 201, and emoji_reactions stayed empty for the
  // stack's whole life. Railway is UTF8, so every spec that types anything
  // outside Latin-1 was red on the harness rather than on the app. TEMPLATE
  // template0 with the C locale is the one combination that permits an
  // explicit encoding regardless of what the cluster defaulted to.
  {
    const { Client } = backendRequire('pg');
    const admin = new Client({ connectionString: `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/postgres` });
    await admin.connect();
    await admin.query("CREATE DATABASE flock_e2e ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0");
    const enc = await admin.query("SELECT pg_encoding_to_char(encoding) AS enc FROM pg_database WHERE datname = 'flock_e2e'");
    await admin.end();
    if (enc.rows[0].enc !== 'UTF8') {
      log(`FAILED: flock_e2e came up ${enc.rows[0].enc}, not UTF8, so emoji cannot be stored and every spec that types one fails on the harness.`);
      process.exit(1);
    }
    log('database encoding verified UTF8');
  }

  process.env.DATABASE_URL = `postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/flock_e2e`;
  process.env.PGHOST = '';            // trap 1
  process.env.PGSSLMODE = 'disable';  // trap 2
  process.env.NODE_ENV = 'development';
  process.env.PORT = String(API_PORT);
  process.env.JWT_SECRET = 'e2e-local-secret';
  // No Google, Gemini, Vision or Resend keys are set on purpose. Every one of
  // those degrades rather than throwing, and a run that cannot spend money is
  // a run that can be left going.
  process.env.PUBLIC_WEB_URL = WEB_BASE;
  // The web build is served from a different port than the API, so every call
  // is cross origin. server.js's allowlist is exact hosts only and deliberately
  // holds no pattern (two successive regexes over *.vercel.app were bypassed),
  // so 127.0.0.1:3199 is not on it and never should be. EXTRA_CORS_ORIGIN is
  // the opt-in that exists for precisely this, and it is UNSET in production.
  process.env.EXTRA_CORS_ORIGIN = WEB_BASE;
  // FRONTEND_URL is the first entry of that same allowlist, and it also decides
  // where emailed links point.
  process.env.FRONTEND_URL = WEB_BASE;

  log('booting backend (this runs the real migrations)');
  require(path.join(BACKEND, 'server.js'));
  await waitFor(async () => (await fetch(`${API_BASE}/api/health`)).ok, 60000, 'the api');
  log(`api up on ${API_BASE}`);

  // Static server with SPA fallback. frontend/src/index.js is a path router
  // (/, /app, /privacy, /i/:token, /admin/moderation ...), so every unknown
  // path has to return index.html or half the app 404s under a browser.
  const express = backendRequire('express');
  const app = express();
  // THE WAY TO STOP IT FROM A SCRIPT. ctrl-c works in a terminal and nowhere
  // else: on Windows a background process cannot be sent SIGINT or SIGTERM,
  // only ended, and an ended process runs none of the stop below. Every
  // scripted run therefore left its Postgres children behind without a parent
  // and its data folder in the temp directory, a few of each per run, until
  // somebody cleared them by hand. A script asks instead:
  //   curl -X POST http://127.0.0.1:3199/__stack/stop
  // and waits for the process to leave. The server listens on 127.0.0.1 only.
  app.post('/__stack/stop', (_req, res) => {
    res.json({ stopping: true });
    stop();
  });
  app.use(express.static(BUILD_DIR, { index: false, maxAge: 0 }));
  app.get('*', (_req, res) => res.sendFile(path.join(BUILD_DIR, 'index.html')));
  await new Promise((r) => app.listen(WEB_PORT, '127.0.0.1', r));

  log(`web up on ${WEB_BASE}`);
  log('');
  log(`  OPEN: ${WEB_BASE}/app`);
  log(`  API:  ${API_BASE}`);
  log('');
  log('ctrl-c to stop, or POST /__stack/stop on the web port. the database is thrown away on exit.');

  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  // Declared as a function so the stop route above, registered before the
  // server listens, can name it.
  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    log('stopping');
    // Asked to leave first, on Windows. The library's stop there is
    // `taskkill /f /t`, and a server that sees a child die before its own
    // turn comes forks a recovery process, which is then left with no parent
    // holding the port (clearDeadRuns says what that costs the next boot).
    // pg_ctl has the server shut itself down; the library's stop is for when
    // that did not work.
    const server = pg.process;
    let left = false;
    if (process.platform === 'win32' && server && server.spawnfile) {
      try {
        execFileSync(path.join(path.dirname(server.spawnfile), 'pg_ctl.exe'),
          ['stop', '-D', dataDir, '-m', 'immediate', '-w', '-t', '20'],
          { timeout: 30000, windowsHide: true, stdio: 'ignore' });
        for (let i = 0; i < 200 && server.exitCode === null && server.signalCode === null; i += 1) {
          await new Promise((r) => setTimeout(r, 25));
        }
        left = server.exitCode !== null || server.signalCode !== null;
      } catch { /* no pg_ctl, or it would not answer: forced below */ }
    }
    // The library waits for an exit that has already happened, so it is not
    // asked when the server has left.
    if (left) pg.process = undefined;
    else try { await pg.stop(); } catch { /* already gone */ }
    // The library removes the folder inside its own stop, once, and a file a
    // server process is still letting go of makes that fail on Windows. A few
    // patient tries, so a stopped stack leaves nothing in the temp directory.
    for (let i = 0; i < 20 && fs.existsSync(dataDir); i += 1) {
      try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* still closing */ }
      if (fs.existsSync(dataDir)) await new Promise((r) => setTimeout(r, 250));
    }
    process.exit(0);
  }
}

main().catch((err) => {
  log(`failed: ${err.stack || err.message}`);
  process.exit(1);
});
