#!/usr/bin/env node
/* Build the real frontend, pointed at the local end to end API. */
'use strict';

const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..');
const FRONTEND = path.join(REPO, 'frontend');
const OUT = path.join(__dirname, 'build');
const CRA_BUILD = path.join(FRONTEND, 'build');

const API_PORT = Number(process.env.E2E_API_PORT || 5199);
const API_BASE = `http://127.0.0.1:${API_PORT}`;

function log(m) { process.stdout.write(`[e2e-build] ${m}\n`); }

// Whatever is in frontend/build right now belongs to somebody else. Move it
// aside rather than destroying it, and put it back afterwards.
const STASH = path.join(FRONTEND, 'build.e2e-stashed');

function restore() {
  try {
    if (fs.existsSync(STASH)) {
      fs.rmSync(CRA_BUILD, { recursive: true, force: true });
      fs.renameSync(STASH, CRA_BUILD);
      log('restored the previous frontend/build');
    }
  } catch (err) {
    log(`could not restore frontend/build: ${err.message}`);
  }
}

log(`building with REACT_APP_API_URL=${API_BASE}`);
// The rename below would fail onto the existing folder on Windows and leave both in
// place, so the stash goes back first, and this run stashes it again like any other.
if (fs.existsSync(STASH)) {
  log('an earlier run left frontend/build stashed; putting it back first');
  restore();
}
if (fs.existsSync(CRA_BUILD)) fs.renameSync(CRA_BUILD, STASH);

try {
  const res = spawnSync('npm', ['run', 'build'], {
    cwd: FRONTEND,
    stdio: 'inherit',
    shell: true,
    env: {
      ...process.env,
      CI: 'true',
      REACT_APP_API_URL: API_BASE,
      // The analytics key must not be live in a run that clicks every button a few
      // hundred times.
      REACT_APP_POSTHOG_KEY: '',
      REACT_APP_POSTHOG_HOST: '',
      REACT_APP_SENTRY_DSN: '',
      // An empty value set here wins over the .env file (dotenv never overwrites a
      // variable that is already set), and the map code treats empty as no key.
      REACT_APP_MAPTILER_KEY: '',
      // A production-mode build with no MapTiler key draws no basemap as a release.
      REACT_APP_KEYLESS_BASEMAP: 'carto',
    },
  });
  if (res.status !== 0) {
    log('build failed');
    restore();
    process.exit(res.status || 1);
  }

  fs.rmSync(OUT, { recursive: true, force: true });
  fs.cpSync(CRA_BUILD, OUT, { recursive: true });
  log(`build copied to ${OUT}`);
} finally {
  fs.rmSync(CRA_BUILD, { recursive: true, force: true });
  restore();
}

// The CSP has to learn about the local API, and this is the only place that is allowed to
// teach it.
{
  const indexPath = path.join(OUT, 'index.html');
  const html = fs.readFileSync(indexPath, 'utf8');
  const WS_BASE = API_BASE.replace('http://', 'ws://');
  const patched = html.replace(/connect-src ([^;"]*)/, (m, srcs) => `connect-src ${srcs} ${API_BASE} ${WS_BASE}`);
  if (patched === html) {
    log('FAILED: could not find connect-src in the built index.html, so the app cannot reach the local api.');
    process.exit(1);
  }
  fs.writeFileSync(indexPath, patched);
  log(`csp connect-src widened for the local api only (${API_BASE})`);
}

// The check is "is the local base present", NOT "is the production host absent", and the
// difference matters.
const jsDir = path.join(OUT, 'static', 'js');
const bundles = fs.readdirSync(jsDir).filter((f) => f.endsWith('.js'));
const pointed = bundles.filter((f) => fs.readFileSync(path.join(jsDir, f), 'utf8').includes(API_BASE));
if (pointed.length === 0) {
  log(`FAILED: no bundle names ${API_BASE}, so the build did not take the variable and this app talks to production.`);
  process.exit(1);
}
log(`verified: ${pointed.length} bundle(s) name the local api (${API_BASE})`);
