'use strict';
// An embedded-Postgres suite ends by stopping its postmaster and removing its data
// directory (embeddedPgPort.js).

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MIN_AGE_MS = 5 * 60 * 1000;           // a live suite's server is seconds old
const DIR_MIN_AGE_MS = 30 * 60 * 1000;      // a live suite's directory is minutes old
const BINARY_MARK = '@embedded-postgres';   // the path every one of ours runs from

// The creation time is Unix epoch milliseconds, the count Date.now() is in, so an age is
// one subtraction in one time base.
function processRowsScript(filter) {
  return `Get-CimInstance Win32_Process -Filter "${filter}" | ` +
    'ForEach-Object { if ($_.CreationDate) { "PG $($_.ProcessId) $($_.ParentProcessId) ' +
    '$(([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()) $($_.CommandLine)" } }';
}

// The probe's output: every pid on the machine from the ALL line, and one
// row per PG line. Lines of any other shape are ignored.
function parseProbe(stdout) {
  const alive = new Set();
  const rows = [];
  for (const line of String(stdout || '').split(/\r?\n/)) {
    if (line.startsWith('ALL ')) {
      for (const p of line.slice(4).trim().split(/\s+/)) if (p) alive.add(Number(p));
    } else if (line.startsWith('PG ')) {
      const m = line.match(/^PG (\d+) (\d+) (\d+) (.*)$/);
      if (m) rows.push({ pid: Number(m[1]), parent: Number(m[2]), createdMs: Number(m[3]), cmd: m[4] || '' });
    }
  }
  return { alive, rows };
}

// The three conditions of the header, all of them: ours, parent gone, and
// at least MIN_AGE_MS old by the one clock both times were read in.
function isOrphan(row, alive, nowMs) {
  const ours = row.cmd.includes(BINARY_MARK);
  const parentGone = !alive.has(row.parent);
  return ours && parentGone && nowMs - row.createdMs >= MIN_AGE_MS;
}

function sweepProcesses() {
  if (process.platform !== 'win32') return { killed: 0, seen: 0 };
  const probe = spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    // Every pid on the machine on one line, then one line per postgres.exe.
    '$all = (Get-CimInstance Win32_Process | ForEach-Object { $_.ProcessId }) -join " "; ' +
    '"ALL $all"; ' +
    processRowsScript("name='postgres.exe'"),
  ], { encoding: 'utf8', timeout: 60000 });
  if (probe.status !== 0) return { killed: 0, seen: 0, probeFailed: true };
  const { alive, rows } = parseProbe(probe.stdout);
  const now = Date.now();
  let killed = 0;
  for (const r of rows) {
    if (!isOrphan(r, alive, now)) continue;
    try { spawnSync('taskkill', ['/pid', String(r.pid), '/f'], { timeout: 20000 }); killed += 1; } catch (_) { /* best effort */ }
  }
  return { killed, seen: rows.length };
}

function sweepDirectories() {
  let removed = 0;
  let names = [];
  try { names = fs.readdirSync(os.tmpdir()); } catch (_) { return removed; }
  const cutoff = Date.now() - DIR_MIN_AGE_MS;
  for (const name of names) {
    if (!/^flock-[a-z0-9-]+-pg-/i.test(name)) continue;
    const full = path.join(os.tmpdir(), name);
    let st;
    try { st = fs.statSync(full); } catch (_) { continue; }
    if (!st.isDirectory() || st.mtimeMs > cutoff) continue;
    try { fs.rmSync(full, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 }); removed += 1; } catch (_) { /* still held; next run */ }
  }
  return removed;
}

if (require.main === module) {
  const p = sweepProcesses();
  const d = sweepDirectories();
  const note = p.probeFailed ? ' (process table unavailable, processes left as they are)' : '';
  console.log(`[sweep] ${p.killed} orphaned embedded postgres killed of ${p.seen} seen, ${d} stale data directories removed${note}`);
}

module.exports = {
  sweepProcesses,
  sweepDirectories,
  processRowsScript,
  parseProbe,
  isOrphan,
  MIN_AGE_MS,
  DIR_MIN_AGE_MS,
  BINARY_MARK,
};
