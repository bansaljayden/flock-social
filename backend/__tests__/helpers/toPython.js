'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const TRAIN_DIR = path.join(__dirname, '..', '..', 'scripts', 'ml', 'train');
const PANDAS = 'pandas, numpy';
const TRAINER = 'pandas, numpy, sklearn, xgboost';
const RUN_MS = 600000;

const found = new Map();
// The first Python here that can import `modules`, or null.
function pythonWith(modules) {
  if (!found.has(modules)) {
    found.set(modules, ['python', 'python3'].find((bin) => (
      spawnSync(bin, ['-c', `import ${modules}`], { encoding: 'utf8' }).status === 0)) || null);
  }
  return found.get(modules);
}

const skipWithout = (modules) => (pythonWith(modules) ? false : `python with ${modules} not available`);

// The options and body of a case that runs one of the training folder's own Python test
// files, with every pipeline switch in this environment unset.
function pythonSuite(file, { modules = PANDAS, atLeast, passed = [], env = {} }) {
  // spawnSync blocks the event loop, so the child has its own timeout and the case a
  // minute more to report it.
  return [{ skip: skipWithout(modules), timeout: RUN_MS + 60000 }, (t) => {
    const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(FLOCK|ML)_/.test(k)));
    const r = spawnSync(pythonWith(modules), [file], {
      cwd: TRAIN_DIR, encoding: 'utf8', env: { ...clean, ...env }, maxBuffer: 64 * 1024 * 1024, timeout: RUN_MS,
    });
    const out = r.stdout || '';
    assert.equal(r.status, 0, `status ${r.status}, signal ${r.signal}, ${r.error || 'no spawn error'}\n${out}\n${(r.stderr || '').slice(-4000)}`);
    for (const line of out.match(/^SKIP .*$/gm) || []) t.diagnostic(line);
    const summary = out.match(/(\d+)\/(\d+) passed/);
    assert.ok(summary, out);
    assert.equal(summary[1], summary[2]);
    assert.ok(Number(summary[2]) >= atLeast, `only ${summary[2]} checks ran`);
    for (const name of passed) assert.match(out, new RegExp(`^PASS  ${name}`, 'm'), `${name} did not run and pass`);
  }];
}

// Runs a Python script written for one case, as `script <training folder> [rows file] ...args`,
// and returns the JSON on its RESULT line.
function runDriver(script, rows, ...args) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flock-python-'));
  const driver = path.join(dir, 'drive.py');
  const data = path.join(dir, 'rows.json');
  fs.writeFileSync(driver, script);
  if (rows) fs.writeFileSync(data, JSON.stringify(rows));
  let r;
  try {
    r = spawnSync(pythonWith(PANDAS), [driver, TRAIN_DIR, ...(rows ? [data] : []), ...args], { encoding: 'utf8', maxBuffer: 1 << 27 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(r.status, 0, r.stderr);
  const line = r.stdout.split('\n').find((l) => l.startsWith('RESULT '));
  assert.ok(line, `no RESULT line in:\n${r.stdout}\n${r.stderr}`);
  return JSON.parse(line.slice(7));
}

// Deterministic, so a failure reproduces.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

module.exports = { TRAIN_DIR, PANDAS, TRAINER, pythonWith, skipWithout, pythonSuite, runDriver, rng };
