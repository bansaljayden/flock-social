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
  budgetCeilingBackfill: 0,      // was 59787
  feedbackBackfillMigration: 1,  // was 59641
  mlClockAxisBackfill: 2,        // was 59643
  mlCorpusDedupe: 3,             // was 59647
  mlLabelProvenance: 4,          // was 59651
  mlExportContracts: 5,          // was 59723
  mlFeedbackLabels: 6,           // was 59751
  mlExportColumnGrowth: 7,       // was 59761
  moderationProfileBio: 8,       // was 54411
  migrationBootSafety: 9,        // new in 2026-08-20; never had a hardcoded port
  migrationSearchPath: 10,       // new in 2026-08-20; never had a hardcoded port
  photoSpendLedger: 11,          // new in 2026-08-20; never had a hardcoded port
  flockLifecycle: 12,            // new in 2026-08-25; never had a hardcoded port
  accountDeletionSurface: 13,    // new in 2026-08-26; never had a hardcoded port
  dumpLiteralRestore: 14,        // new in 2026-08-26; never had a hardcoded port
  userSearchRanking: 15,         // new in 2026-08-26; never had a hardcoded port
  demoLocalStack: 16,            // scripts/demoLocalStack.js, not a suite: the
  mlOpenHoursSkip: 17,           // new in 2026-09-03; the open-hours call filter
  sqlParameterTypes: 18,         // new in 2026-09-22; prepares every static
                                 // statement in the app against a migrated schema, so
                                 // Postgres is the judge of whether a parameter's types
                                 // agree.
  venueBillingWriter: 19,        // new in 2026-09-24; runs the Roost Stripe
                                 // writer's one statement against a real,
                                 // migrated schema.
  usageMeters: 20,               // new in 2026-09-24; the free-tier meters
                                 // written through to usage_meters and loaded back as a
                                 // restart would, and the first-week grace computed by
                                 // Postgres.
  graceIdentity: 21,             // new in 2026-09-24; the first week once per
                                 // identity, through real signup and
                                 // deletion routes (migration 076).
  budgetBillIntegrity: 22,       // new in 2026-09-25; the budget's settled
                                 // number across departures and resets, the bill's payer
                                 // handoff, the block rule on its total, and answers that
                                 // cross on the wire, through the real routes.
  roostNotice: 23,               // new in 2026-09-24; the Roost notice sweep,
                                 // its window and the deals and digest it keeps on
                                 // (migration 077).
  checkThenActRaces: 24,         // new in 2026-09-25; bursts against the mail
                                 // budget claims and overlapping Pro syncs, on
                                 // real advisory locks.
  sosStandDownEndsTheChase: 25,  // new in 2026-09-25; an SOS, its stand-down
                                 // and the location follow-up that must not outlive it,
                                 // through the real routes (migration 084).
  flockTransactionIntegrity: 26, // new in 2026-09-25; an account deletion
                                 // racing a plan delete, and a plan edit
                                 // whose night-of reset fails, on real locks.
  deviceTokenClaims: 27,         // new in 2026-09-25; which session keeps a
                                 // phone's push token when two registrations race, what
                                 // sign-out deletes, and whose clock quiet hours read
                                 // (migration 085).
  planFlowRaces: 28,             // new in 2026-09-25; overlapping completion
                                 // sweeps, the guest-to-member vote carry and
                                 // the two venue tallies, on real row locks.
  planFlowLocks: 29,             // new in 2026-09-25; whose guest row a join
                                 // may retire, the join/vote lock order, the plan closing
                                 // mid-join, fan-outs under the row lock and the
                                 // un-vote's reads.
  venueCurrentOwner: 30,         // new in 2026-09-25; only the current
                                 // verified, unbanned owner of a place speaks as it or
                                 // reads its owner data (replies, readings, cohort, tap
                                 // name, sensor status).
  sensorIngestStatement: 31,     // new in 2026-09-25; the one-statement sensor
                                 // ingest run against a real, migrated schema.
  sessionRenewal: 36,            // new in 2026-09-27; the refresh credential
                                 // (migration 097): rotation, replay, the token_version
                                 // bind and bans, on real row locks.
  profileSettingsAndStreak: 57,  // new in 2026-09-27; overlapping settings
                                 // saves merged by the upsert, and the profile streak
                                 // counted in the person's own days.
  harvestVenueFilter: 64,        // new in 2026-09-28; the Venue Filter harvest
                                 // writing weekly rows and new ml_venues rows into a
                                 // real, migrated schema.
  harvestedIsolation: 65,        // new in 2026-09-28; harvested venues change
                                 // no other venue's neighbour features or score,
                                 // and the export leaves them out by default.
  friendWithdrawnRealDb: 66,     // new in 2026-10-03; a declined request,
                                 // cancelled, through the real friends router
                                 // and migration 113's widened CHECK.
  venueReplyReportRealDb: 67,    // new in 2026-10-03; an owner's reply
                                 // reported, hidden and replaced through the
                                 // real routes and migration 114.
  reviewSeedBudgetRealDb: 68,    // new in 2026-10-03; the App Review seed
                                 // run for real, then the budget route shows
                                 // the reviewer a ceiling.
  collectWeeklyStalest: 81,      // new in 2026-10-06; the weekly refresh run
                                 // piece after piece with --order=stalest.
  birdiePlanRealDb: 53,          // new in 2026-11-03; the plan Birdie reads for
                                 // a member asking from inside a flock: the membership
                                 // gate, the going count and the picks, on a real,
                                 // migrated schema.
  birdieConsentCopyRealDb: 90,   // new in 2026-10-06; which question a Birdie
                                 // yes answered (migration 122) and the zone /chat reads
                                 // on it, through the real router.
  venuePublicEventsRealDb: 93,   // new in 2026-10-20; a venue's events on its
                                 // card (GET /public-events): verified owners, dates, the
                                 // 21 rule, reports and takedowns, through the real
                                 // routes.
  invitesAndSuggestions: 47,     // new in 2026-11-02; who can add an account
                                 // to a plan and who Quick Add suggests it to (migration
                                 // 133), through the real invite, socket and suggestion
                                 // code.
  venueDealsParity: 86,          // new in 2026-11-03; one deals read for the
  adminAccessKeys: 59,           // new in 2026-11-05; admin access keys
                                 // (migration 135): minting, the route list, expiry,
                                 // revocation and the use log, through every real router
                                 // in server.js order.
  sensorTableHistoryStatement: 92, // new in 2026-10-23; the table history
                                 // (migration 131): the seatings statement, the medians,
                                 // the waits, the switches and the public summary against
                                 // a real, migrated schema.
  receiptInboxRealDb: 77,        // new in 2026-11-05; receipts forwarded from
                                 // the owner's Gmail through the signed webhook, and what
                                 // each one does to the reconciled lines and the expense
                                 // list (migration 134).
  feedbackPlanWindowRealDb: 74,  // new in 2026-11-06; a plan member's report
                                 // counting until noon the next day (migration 136),
                                 // through the real feedback router.
  ownerStrikeAssertionRealDb: 61, // new in 2026-11-17; the owner slider's
  setAsideHarvestedCurves: 94,   // new in 2026-11-21; the curve table swapped
                                 // for one without the harvested venues'
                                 // curves, and those put back for the ship.
  googleSignInRealDb: 83,        // new in 2026-11-23; an iPhone Google sign-in
                                 // through the real token check and the real
                                 // route, onto a migrated schema.
  oauthAccountConflictsRealDb: 32, // new in 2026-11-24; Google and Apple
                                 // sign-ins meeting an address another way in holds, an
                                 // unconfirmed account with friends in it, `intent` and
                                 // `created`, and build 53's Confirm-it's-you re-send.
  importFilterCache: 88,         // new in 2026-11-25; the filter cache replayed
                                 // offline through the harvest's real writer, exported,
                                 // and compared row for row with the offline import's
                                 // generator (--parity).
  labelQuarantineSql: 37,        // new in 2026-11-27; the label quarantine's
                                 // SQL (the older CSV export and the admin
                                 // Model card) run against the real schema.
  addFriendsRealDb: 44,          // new in 2026-11-23; the Add Friends rebuild's
                                 // server half (code links and previews, the cancel that
                                 // only cancels, a yes to a declined request, contact and
                                 // Quick Add photos) through the real friends router.
  noDeviceEmailRealDb: 33,       // new in 2026-12-08; the email a friend
                                 // request or a plan invite sends when the account has no
                                 // device: the one-a-day claim under its lock, and the
                                 // push path that calls it.
  sendOnceRealDb: 40,            // new in 2026-12-10; a retry of a message
  friendFirstMessageRealDb: 62,  // new in 2026-12-16; the one message a
                                 // friend request carries (migration 142), through the
                                 // friends, messages and moderation routers.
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
