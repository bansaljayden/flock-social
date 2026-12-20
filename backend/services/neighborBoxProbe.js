'use strict';
// The homepage demo's slow cold builds come from one read.

const pool = require('../config/database');
const { NEIGHBOR_BOX_SQL, NEIGHBOR_BOX_DEG } = require('./mlPredictor');

const PROBE_INTERVAL_MS = 6 * 60 * 60 * 1000;
// After boot's own sweeps (the last kickoff is the money watch's at 120 s).
const PROBE_KICKOFF_MS = 15 * 60 * 1000;
// A probe is never worth a long statement on the primary.
const PROBE_TIMEOUT_MS = 30 * 1000;

// A sample that lands on no row is a probe skipped, not an error.
const PICK_SQL = `SELECT latitude, longitude
  FROM ml_venues TABLESAMPLE SYSTEM (1)
  WHERE latitude IS NOT NULL AND longitude IS NOT NULL
  ORDER BY random()
  LIMIT 1`;

function probeEnabled() {
  return String(process.env.NEIGHBOR_PROBE_DISABLED || '').toLowerCase() !== 'true';
}

const MB = (blocks) => ((blocks || 0) * 8192 / 1e6).toFixed(1);

// One line from EXPLAIN's JSON.
function describeProbe(top) {
  const steps = [];
  let curveRows = 0;
  let workers = 0;
  (function walk(node) {
    if (Number.isFinite(node['Workers Launched'])) workers += node['Workers Launched'];
    const loops = node['Actual Loops'] || 1;
    const kids = node.Plans || [];
    const kidMs = kids.reduce((s, k) => s + (k['Actual Total Time'] || 0) * (k['Actual Loops'] || 1), 0);
    const kidRead = kids.reduce((s, k) => s + (k['Shared Read Blocks'] || 0), 0);
    const rows = Math.round((node['Actual Rows'] || 0) * loops);
    if (node['Relation Name'] === 'ml_venue_baselines') curveRows += rows;
    steps.push({
      node,
      rows,
      ms: Math.max(0, (node['Actual Total Time'] || 0) * loops - kidMs),
      read: Math.max(0, (node['Shared Read Blocks'] || 0) - kidRead),
    });
    kids.forEach(walk);
  })(top.Plan);
  const all = steps.reduce((s, x) => s + x.ms, 0) || 1;
  const name = (n) => n['Node Type']
    + (n['Index Name'] ? ` using ${n['Index Name']}` : '')
    + (n['Relation Name'] ? ` on ${n['Relation Name']}` : '');
  const slowest = steps.filter((x) => x.ms / all >= 0.05).sort((a, b) => b.ms - a.ms).slice(0, 4)
    .map((x) => `${name(x.node)} ${(x.ms / 1000).toFixed(2)} s (${Math.round((100 * x.ms) / all)}%, `
      + `${x.rows.toLocaleString('en-US')} rows, missed ${MB(x.read)} MB)`);
  const r = top.Plan;
  // PostgreSQL 17 renamed the key; absent on either name means track_io_timing
  // is off, and the line then makes no claim about disk.
  const ioMs = r['Shared I/O Read Time'] ?? r['I/O Read Time'];
  return `${((top['Execution Time'] || 0) / 1000).toFixed(2)} s for ${curveRows.toLocaleString('en-US')} curve rows`
    + ` in ${Math.round(r['Actual Rows'] || 0)} slots; shared-buffer misses ${MB(r['Shared Read Blocks'])} MB`
    + ` (${(r['Shared Read Blocks'] || 0).toLocaleString('en-US')} blocks, `
    + `${Number.isFinite(ioMs) ? `${(ioMs / 1000).toFixed(2)} s reading them` : 'read time not tracked'}),`
    + ` hits ${MB(r['Shared Hit Blocks'])} MB; slowest steps: ${slowest.join('; ') || 'none over 5%'}`
    + (workers > 0 ? `; parallel plan, ${workers} worker(s) launched: step times are summed over the workers` : '');
}

let running = false;

// Returns the logged line, or null when nothing ran. Never throws: a probe
// that fails says so in the log and leaves the app alone.
async function runNeighborBoxProbe({ random = Math.random } = {}) {
  if (!probeEnabled() || running) return null;
  running = true;
  let client = null;
  let broken = false;
  try {
    const picked = await pool.query(PICK_SQL);
    const venue = picked.rows && picked.rows[0];
    if (!venue) return null;
    // The box the scores read: centred on the bucketed coordinates, as
    // mlPredictor.getNeighborActivity buckets them.
    const bLat = (+venue.latitude).toFixed(3);
    const bLng = (+venue.longitude).toFixed(3);
    const dow = Math.min(6, Math.floor(random() * 7));
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query(`SET LOCAL statement_timeout = ${PROBE_TIMEOUT_MS}`);
    const res = await client.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${NEIGHBOR_BOX_SQL}`,
      [Number(bLat), Number(bLng), NEIGHBOR_BOX_DEG, dow]);
    await client.query('COMMIT');
    const doc = res.rows[0]['QUERY PLAN'];
    const top = (typeof doc === 'string' ? JSON.parse(doc) : doc)[0];
    const line = `[neighbour-probe] box ${bLat},${bLng} weekday ${dow}: ${describeProbe(top)}`;
    console.log(line);
    return line;
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => { broken = true; });
    console.warn('[neighbour-probe] failed:', err && err.message);
    return null;
  } finally {
    // A connection whose ROLLBACK failed is not one to hand back to the pool.
    if (client) client.release(broken || undefined);
    running = false;
  }
}

module.exports = {
  runNeighborBoxProbe,
  probeEnabled,
  PROBE_INTERVAL_MS,
  PROBE_KICKOFF_MS,
  __test: { describeProbe, PICK_SQL, PROBE_TIMEOUT_MS },
};
