#!/usr/bin/env node
/* A whole Flock, running on this machine, for a browser to actually use. */
'use strict';

// UTC, before anything reads a Date.
process.env.TZ = 'UTC';

const path = require('path');
const fs = require('fs');
const os = require('os');
const { createRequire } = require('module');
const net = require('net');
const { execFileSync } = require('child_process');

// Resolve backend dependencies the way the backend itself would.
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

// A pid some other process has since taken keeps its folder; that errs toward leaving a
// folder, never toward removing a live stack's database.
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
  // postmaster.pid points at a dead process and the port reads as held by a pid that does
  // not exist.
  if (process.platform === 'win32' && await portTaken(PG_PORT)) ended += endOrphanedWorkers();
  if (ended) {
    log(`stopped ${ended} database process(es) an earlier run left behind`);
    // The port is released a moment after the process goes.
    for (let i = 0; i < 20 && await portTaken(PG_PORT); i += 1) await new Promise((r) => setTimeout(r, 250));
  }
}

async function main() {
  await clearDeadRuns();

  // Say which port is taken and stop.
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

  // Asserted as "the local base is present", not "the production host is absent".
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
  // Create database by hand, with the encoding forced, rather than pg.createDatabase().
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
  // No Google, Gemini, Vision or Resend keys are set on purpose.
  process.env.PUBLIC_WEB_URL = WEB_BASE;
  // The web build is served from a different port than the API, so every call is cross
  // origin.
  process.env.EXTRA_CORS_ORIGIN = WEB_BASE;
  // FRONTEND_URL is the first entry of that same allowlist, and it also decides
  // where emailed links point.
  process.env.FRONTEND_URL = WEB_BASE;

  log('booting backend (this runs the real migrations)');
  require(path.join(BACKEND, 'server.js'));
  await waitFor(async () => (await fetch(`${API_BASE}/api/health`)).ok, 60000, 'the api');
  log(`api up on ${API_BASE}`);

  // Static server with SPA fallback.
  const express = backendRequire('express');
  const app = express();
  // A script asks instead: curl -X POST http://127.0.0.1:3199/__stack/stop and waits for
  // the process to leave.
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
    // Asked to leave first, on Windows.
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
    // The library removes the folder inside its own stop, once, and a file a server
    // process is still letting go of makes that fail on Windows.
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
