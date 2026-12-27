'use strict';
// Port allocation for the suites that boot a real embedded Postgres.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const PROBE = path.join(__dirname, 'probeFreePort.js');

const BASE = 41000;
const SPAN = 85;
const DYNAMIC_PORTS_FROM = 49152;

// Every suite that boots an embedded Postgres must appear here, with a slot no other
// suite uses.
const SUITE_SLOTS = {
  budgetCeilingBackfill: 0,
  feedbackBackfillMigration: 1,
  mlClockAxisBackfill: 2,
  mlCorpusDedupe: 3,
  mlLabelProvenance: 4,
  mlExportContracts: 5,
  mlFeedbackLabels: 6,
  mlExportColumnGrowth: 7,
  moderationProfileBio: 8,
  migrationBootSafety: 9,
  migrationSearchPath: 10,
  photoSpendLedger: 11,
  flockLifecycle: 12,
  accountDeletionSurface: 13,
  dumpLiteralRestore: 14,
  userSearchRanking: 15,
  demoLocalStack: 16, // scripts/demoLocalStack.js, the screenshot demo database
  mlOpenHoursSkip: 17,
  sqlParameterTypes: 18,
  venueBillingWriter: 19,
  usageMeters: 20,
  graceIdentity: 21,
  budgetBillIntegrity: 22,
  roostNotice: 23,
  checkThenActRaces: 24,
  sosStandDownEndsTheChase: 25,
  flockTransactionIntegrity: 26,
  deviceTokenClaims: 27,
  planFlowRaces: 28,
  planFlowLocks: 29,
  venueCurrentOwner: 30,
  sensorIngestStatement: 31,
  sessionRenewal: 36,
  profileSettingsAndStreak: 57,
  harvestVenueFilter: 64,
  harvestedIsolation: 65,
  friendWithdrawnRealDb: 66,
  venueReplyReportRealDb: 67,
  reviewSeedBudgetRealDb: 68,
  collectWeeklyStalest: 81,
  birdiePlanRealDb: 53,
  birdieConsentCopyRealDb: 90,
  venuePublicEventsRealDb: 93,
  invitesAndSuggestions: 47,
  venueDealsParity: 86,
  adminAccessKeys: 59,
  sensorTableHistoryStatement: 92,
  receiptInboxRealDb: 77,
  feedbackPlanWindowRealDb: 74,
  ownerStrikeAssertionRealDb: 61,
  setAsideHarvestedCurves: 94,
  outingSurveyRealDb: 91,
  googleSignInRealDb: 83,
  oauthAccountConflictsRealDb: 32,
  importFilterCache: 88,
  labelQuarantineSql: 37,
  addFriendsRealDb: 44,
  noDeviceEmailRealDb: 33,
  sendOnceRealDb: 40,
  friendFirstMessageRealDb: 62,
  sosLostMailRealDb: 34,
  venueAutoVerifyRealDb: 38,
  webPlanStart: 35,
  guestVotesFull: 39,
  venueOptionsRealDb: 41,
  venuesOnFlock: 42,
  venueInvitesRealDb: 43,
  listedNightsRealDb: 45,
  createRetryRealDb: 46,
};

// Two suites sharing a slot would silently reintroduce exactly the collision the slots
// exist to prevent, and it would show up as a rare flake rather than as an error.
{
  const seen = new Map();
  for (const [suite, slot] of Object.entries(SUITE_SLOTS)) {
    if (seen.has(slot)) {
      throw new Error(
        `embeddedPgPort: slot ${slot} is claimed by both "${seen.get(slot)}" and ` +
        `"${suite}". Every suite needs a slot of its own or their port ranges overlap.`
      );
    }
    seen.set(slot, suite);
    if (!Number.isInteger(slot) || slot < 0 || BASE + ((slot + 1) * SPAN) > DYNAMIC_PORTS_FROM) {
      throw new Error(
        `embeddedPgPort: slot ${slot} ("${suite}") ends at port ${BASE + ((slot + 1) * SPAN) - 1}, ` +
        `past ${DYNAMIC_PORTS_FROM - 1}. Windows reserves blocks of the dynamic range at boot, so a ` +
        'range up there can be unbindable from one day to the next. Pick a lower free slot.'
      );
    }
  }
}

function rangeFor(suite) {
  const slot = SUITE_SLOTS[suite];
  if (slot === undefined) {
    throw new Error(
      `embeddedPgPort: unknown suite "${suite}". Add it to SUITE_SLOTS in ` +
      `${__filename} with a slot number no other suite uses, so its port range ` +
      'stays disjoint from every other suite that boots an embedded Postgres.'
    );
  }
  return BASE + (slot * SPAN);
}

/** Pick a port for `suite`'s embedded Postgres. */
function pickEmbeddedPgPort(suite) {
  const base = rangeFor(suite);
  // Math.imul with Knuth's multiplier before the modulo: on Windows pids are multiples of
  // 4, so a bare `pid % SPAN` would only ever reach a quarter of the range.
  const start = base + ((Math.imul(process.pid, 2654435761) >>> 0) % SPAN);

  const probe = spawnSync(
    process.execPath,
    [PROBE, String(base), String(SPAN), String(start)],
    { encoding: 'utf8', timeout: 20000 }
  );
  const found = Number(String(probe.stdout || '').trim());
  if (probe.status === 0 && Number.isInteger(found) && found >= base && found < base + SPAN) {
    return found;
  }
  // The probe itself could not run (a timeout, or a sandbox that blocks spawn).
  return start;
}

/** True if nothing is listening on `port` right now. Synchronous. */
function isPortFree(port) {
  const probe = spawnSync(
    process.execPath,
    [PROBE, String(port), '1', String(port)],
    { encoding: 'utf8', timeout: 20000 }
  );
  return probe.status === 0;
}

/**
 * Build the EmbeddedPostgres all nine suites want, with its server log captured so that a
 * start failure can quote it.
 */
// This is the fix for the orphan leak, and it is not the leak everyone assumed.
const NO_IO_WORKERS = ['-c', 'io_method=sync'];

function createEmbeddedPostgres(EmbeddedPostgres, { suite, port, databaseDir }) {
  const log = [];
  const pg = new EmbeddedPostgres({
    databaseDir,
    user: 'postgres',
    password: 'postgres',
    port,
    persistent: false,
    postgresFlags: NO_IO_WORKERS,
    onLog: (message) => {
      log.push(String(message).trimEnd());
      if (log.length > 40) log.shift();
    },
  });
  pg.__flockSuite = suite;
  pg.__flockPort = port;
  pg.__flockLog = log;

  // stop(), with the tree taken down.
  const libraryStop = pg.stop.bind(pg);
  pg.stop = async function stopWithSweep() {
    // Nothing running: a second stop.
    if (!pg.process) return libraryStop();
    const pid = pg.process.pid;
    // The pipes are what keep this process alive when a forked child outlives the
    // postmaster: they are this end of the child's stdio.
    const pipes = [pg.process.stdout, pg.process.stderr].filter(Boolean);
    const t0 = Date.now();
    // The library's stop on Windows is `taskkill /f /t`: the tree is ended by force.
    const proc = pg.process;
    let asked = false;
    if (process.platform === 'win32' && databaseDir && askPostmasterToStop(proc, databaseDir)) {
      // pg_ctl has said the server is down; Node hears of the exit a turn of
      // the event loop later.
      const end = Date.now() + 10000;
      while (proc.exitCode === null && proc.signalCode === null && Date.now() < end) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      asked = proc.exitCode !== null || proc.signalCode !== null;
    }
    const tAsk = Date.now() - t0;
    // Who is ours, for the stop that has to be forced: read while the postmaster is still
    // up.
    const table = process.platform === 'win32' && !asked ? postgresProcessTable() : null;
    const root = asked ? null : (table ? ownedPostmaster(pid, table) : { pid, created: null });
    const family = table && root ? descendantsOf(root, table) : [];
    const tProbe = Date.now() - t0 - tAsk;
    let timer = null;
    let stopError = null;
    try {
      if (asked) {
        // What the library's stop would have done next. Its exit hook calls
        // stop() again later and finds nothing running.
        pg.process = undefined;
      } else {
        await Promise.race([
          libraryStop(),
          new Promise((resolve) => { timer = setTimeout(resolve, STOP_TIMEOUT_MS); timer.unref(); }),
        ]);
      }
    } catch (err) {
      // A stop that throws still gets the sweep below.
      stopError = err;
    } finally {
      if (timer) clearTimeout(timer);
      for (const pipe of pipes) {
        try { pipe.destroy(); } catch (_) { /* already closed */ }
      }
    }
    const tStop = Date.now() - t0;
    // Let the family leave on its own first; kill only what is still here
    // after the grace, which is the orphan this whole path exists for.
    const leftovers = await waitGone(root ? [root, ...family] : family, STOP_GRACE_MS);
    if (leftovers.length) {
      killPostgresProcesses(leftovers);
      // A killed process gives its file handles back a moment after it is
      // gone; the removal below has to wait for that moment, not race it.
      await waitGone(leftovers, STOP_GRACE_MS);
    }
    const tGone = Date.now() - t0;
    // The retry is done by hand, with a real wait between attempts, which is what a
    // handle still closing needs.
    let rmError = databaseDir ? await removeDirectoryPatiently(databaseDir, 4, 250) : null;
    let late = [];
    if ((rmError || stopError) && table && root && !alivePid(root.pid)) {
      late = lateBorn(root, family, postgresProcessTable());
      if (late.length) {
        killPostgresProcesses(late);
        await waitGone(late, STOP_GRACE_MS);
      }
    }
    if (rmError) rmError = await removeDirectoryPatiently(databaseDir, 40, 250);
    // FLOCK_PG_DEBUG=1 prints one line per stop, for the day a teardown
    // misbehaves under load and the question is which step took the time.
    if (process.env.FLOCK_PG_DEBUG) {
      const still = Boolean(databaseDir && fs.existsSync(databaseDir));
      const stopNote = stopError ? ' (threw ' + String((stopError && stopError.code) || stopError) + ')' : '';
      const rmNote = rmError ? ' (rm threw ' + String(rmError.code) + ')' : '';
      console.error('[pg-stop ' + suite + '] asked=' + (asked ? 'yes' : 'no') + ' ' + tAsk + 'ms probe ' + tProbe + 'ms root=' + (root ? 'yes' : 'no')
        + ' family=' + family.length + ' stop ' + tStop + 'ms' + stopNote
        + ' gone ' + tGone + 'ms leftovers=' + leftovers.length + ' late=' + late.length
        + ' rm ' + (Date.now() - t0) + 'ms' + rmNote + ' dir-still-there=' + still);
    }
  };
  return pg;
}

/** initialise() + start(), but failing legibly. */
// How long a start may take before it is called a hang.
const START_TIMEOUT_MS = 90000;

// How long a stop may take before the tree is taken down by force.
const STOP_TIMEOUT_MS = 30000;

// How long the postmaster's children get to leave on their own after it is told to stop,
// before any of them is killed.
const STOP_GRACE_MS = 5000;

// Remove a directory that a process may still be letting go of.
async function removeDirectoryPatiently(dir, attempts, delayMs) {
  let last = null;
  for (let i = 0; i < attempts; i += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return null;
    } catch (err) {
      last = err;
      if (!['EBUSY', 'EPERM', 'ENOTEMPTY', 'EACCES'].includes(err && err.code)) return err;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  return last;
}

// Alive by the OS's word, not the process table probe: cheap enough to poll.
function alivePid(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; }
}

// Entries are { pid, created }; the ones whose pid is still taken after `ms`.
async function waitGone(entries, ms) {
  const end = Date.now() + ms;
  let left = entries.filter((e) => alivePid(e.pid));
  while (left.length && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    left = left.filter((e) => alivePid(e.pid));
  }
  return left;
}

// Every postgres.exe on the machine: pid -> { parent, created }.
function postgresProcessTable() {
  const table = new Map();
  if (process.platform !== 'win32') return table;
  const probe = spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    "Get-CimInstance Win32_Process -Filter \"name='postgres.exe'\" | " +
    'ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.CreationDate.Ticks)" }',
  ], { encoding: 'utf8', timeout: 60000 });
  if (probe.status !== 0) return table;
  for (const line of String(probe.stdout || '').split(/\r?\n/)) {
    const m = line.trim().match(/^(\d+) (\d+) (\d+)$/);
    if (m) table.set(Number(m[1]), { parent: Number(m[2]), created: m[3] });
  }
  return table;
}

// The postmaster THIS process spawned: a postgres.exe at `pid` whose parent is this
// process.
function ownedPostmaster(pid, table) {
  if (!pid) return null;
  const row = table.get(pid);
  return row && row.parent === process.pid ? { pid, created: row.created } : null;
}

// The postmaster's descendants, however many forks deep, each with its birth.
function descendantsOf(root, table) {
  const found = new Map();
  if (!root || !table) return [];
  const createdOf = (p) => (p === root.pid ? root.created : (found.get(p) || {}).created);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [pid, row] of table) {
      if (pid === root.pid || found.has(pid)) continue;
      if (row.parent !== root.pid && !found.has(row.parent)) continue;
      const parentCreated = createdOf(row.parent);
      if (parentCreated == null || BigInt(row.created) < BigInt(parentCreated)) continue;
      found.set(pid, { pid, created: row.created });
      grew = true;
    }
  }
  return [...found.values()];
}

// `immediate`: no checkpoint, the data directory is thrown away anyway.
function askPostmasterToStop(proc, databaseDir) {
  try {
    const exe = proc && proc.spawnfile;
    if (!exe) return false;
    const pgCtl = path.join(path.dirname(exe), 'pg_ctl.exe');
    if (!fs.existsSync(pgCtl)) return false;
    const asked = spawnSync(
      pgCtl,
      ['stop', '-D', databaseDir, '-m', 'immediate', '-w', '-t', '20'],
      { encoding: 'utf8', timeout: 30000, windowsHide: true }
    );
    return asked.status === 0;
  } catch (_) {
    return false;
  }
}

// If the table shows that pid as a postgres.exe again with another birth, the pid has a
// new owner and nothing here can be told apart from its children.
function lateBorn(root, family, table) {
  if (!root || !table) return [];
  const now = table.get(root.pid);
  if (now && now.created !== root.created) return [];
  const known = new Set((family || []).map((e) => e.pid));
  return descendantsOf(root, table).filter((e) => !known.has(e.pid));
}

// Kill the listed processes, each checked against a fresh table just before its own kill,
// by pid AND birth: the same pid with a different birth is somebody else.
function killPostgresProcesses(entries) {
  for (const e of entries) {
    if (process.platform === 'win32') {
      const now = postgresProcessTable().get(e.pid);
      if (!now || now.created !== e.created) continue;
      try { spawnSync('taskkill', ['/pid', String(e.pid), '/f'], { timeout: 20000 }); } catch (_) { /* best effort */ }
    } else {
      try { process.kill(e.pid, 'SIGKILL'); } catch (_) { /* gone already */ }
    }
  }
}

async function startEmbeddedPostgres(pg) {
  const suite = pg.__flockSuite || 'unknown suite';
  const port = pg.__flockPort;
  let timer = null;
  try {
    await pg.initialise();
    await Promise.race([
      pg.start(),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const proc = pg.process;
          const pid = proc && proc.pid;
          if (process.platform === 'win32') {
            const table = postgresProcessTable();
            const root = ownedPostmaster(pid, table);
            const family = root ? descendantsOf(root, table) : [];
            killPostgresProcesses(root ? [root, ...family] : family);
          } else if (pid) {
            try { process.kill(pid, 'SIGKILL'); } catch (_) { /* gone already */ }
          }
          for (const pipe of proc ? [proc.stdout, proc.stderr] : []) {
            try { if (pipe) pipe.destroy(); } catch (_) { /* already closed */ }
          }
          reject(new Error(`no "ready to accept connections" within ${START_TIMEOUT_MS / 1000}s`));
        }, START_TIMEOUT_MS);
        timer.unref();
      }),
    ]);
  } catch (err) {
    const occupied = port !== undefined && !isPortFree(port);
    const lines = [
      `Embedded Postgres for ${suite} failed to start on 127.0.0.1:${port}.`,
    ];
    if (occupied) {
      lines.push(
        `Port ${port} is HELD BY ANOTHER PROCESS. The overwhelmingly likely cause is an`,
        'orphaned embedded-postgres left behind by a test run that was killed or crashed.',
        `  Windows:      Get-NetTCPConnection -LocalPort ${port} -State Listen | Select-Object OwningProcess`,
        '                Get-Process postgres | Stop-Process -Force',
        `  macOS/Linux:  lsof -iTCP:${port} -sTCP:LISTEN`,
        '                pkill -f "postgres -D .*flock"'
      );
    } else {
      lines.push(
        `Nothing is listening on ${port}, so this is NOT a squatted port. Read the`,
        'server log below instead (bad data dir, missing initdb locale, out of disk).'
      );
    }
    // Prefer the server's own log lines.
    const log = (pg.__flockLog || []).filter(Boolean);
    const serverLines = log.filter((l) => /\b(LOG|FATAL|PANIC|ERROR|WARNING|HINT):/.test(l));
    const excerpt = serverLines.length ? serverLines : log;
    if (excerpt.length) {
      lines.push('', 'Last lines of the postgres server log:', ...excerpt.slice(-15));
    }
    lines.push(
      '',
      `Underlying rejection: ${err === undefined
        ? 'undefined (embedded-postgres rejects with no value when the server process exits early)'
        : ((err && err.stack) || err)}`
    );
    throw new Error(lines.join('\n'));
  } finally {
    if (timer) clearTimeout(timer);
  }
}

module.exports = {
  removeDirectoryPatiently,
  START_TIMEOUT_MS,
  STOP_TIMEOUT_MS,
  STOP_GRACE_MS,
  postgresProcessTable,
  ownedPostmaster,
  descendantsOf,
  lateBorn,
  killPostgresProcesses,
  pickEmbeddedPgPort,
  isPortFree,
  createEmbeddedPostgres,
  startEmbeddedPostgres,
  SUITE_SLOTS,
  BASE,
  SPAN,
};
