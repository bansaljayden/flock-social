const express = require('express');
const crypto = require('crypto');
const { body, param, query, validationResult } = require('express-validator');
const pool = require('../config/database');
const { authenticate } = require('../middleware/auth');
// Nothing a sensor sends is ever structured.
const { scalarOnly, rejectInvalid } = require('../validators/shape');
// Table monitoring: the `tables` string a reading may carry, and what is done with it.
const {
  MAX_TABLES_LENGTH, readTables, tableCounts, noteIgnoredTables, applyTableReading, applySilentReading,
} = require('../services/sensorTables');
const tableHistory = require('../services/tableHistory');
// Dropped, never refused, like `tables`; the contract is at the top of that file.
const sensorCameraLooks = require('../services/sensorCameraLooks');
// The table routes are a Roost feature, gated the way requireVenueTier gates.
const { checkVenueTier } = require('../services/venueEntitlements');

const router = express.Router();

// The Pi is untrusted: it sits in a bar, and anyone who walks off with it has its API key.

// One beam break per 500 ms at most, so 60 s is about 120.
const MAX_IR_PER_READING = 10000;
// A doorway sensor sees a doorway, not a stadium.
const MAX_THERMAL = 1000;
// 140 dB is a jet engine at 30m. The client clamps to the same ceiling.
const MAX_NOISE_DB = 140;
// Worked out on the device, from the doorway count and the thermal count.
const MAX_OCCUPANCY = 5000;
// A day at most. The device sends null, not 0, when too few people arrived to say.
const MIN_DWELL_MINUTES = 1;
const MAX_DWELL_MINUTES = 1440;
// How far back a device may backfill after an outage.
const MAX_BACKFILL_HOURS = 48;
// Tolerance for a device clock running slightly ahead of ours.
const MAX_CLOCK_SKEW_MS = 2 * 60 * 1000;
// A reading older than this is a backfill (buffer flush), not a live push.
const BACKFILL_THRESHOLD_MS = 60 * 1000;
// How old a row GET /:placeId/current will serve.
const CURRENT_READING_MAX_AGE_MINUTES = 15;
const CURRENT_READING_MAX_AGE_MS = CURRENT_READING_MAX_AGE_MINUTES * 60 * 1000;
// Minimum spacing between accepted rows from one device that could move the live figure.
const MIN_LIVE_GAP_SECONDS = 2;
// A key longer than this is not one of ours; don't hand it to the database.
const MAX_API_KEY_LENGTH = 512;

// Never compared as a literal, or a stolen digest would work as a key.
const DIGEST_FORM = /^sha256:/i;

// One statement, because each is a round trip to another machine.
const INGEST_SQL = `
  WITH device AS (
    SELECT id, device_id, venue_place_id, is_active
      FROM sensor_devices
     WHERE api_key = $1 OR api_key = $2
     LIMIT 1
  ),
  writer AS (
    SELECT id, device_id, venue_place_id
      FROM device
     WHERE is_active
       AND $3::boolean
       AND ($4::varchar IS NULL OR device_id = $4::varchar)
  ),
  dup AS (
    SELECT v.recorded_at
      FROM venue_sensor_data v, writer w
     WHERE $5::boolean
       AND v.sensor_device_id = w.device_id
       AND v.recorded_at = $6::timestamptz
     LIMIT 1
  ),
  touch AS (
    UPDATE sensor_devices s
       SET last_seen_at = NOW()
      FROM writer w
     WHERE s.id = w.id
       AND (EXISTS (SELECT 1 FROM dup)
            OR NOT $7::boolean
            OR s.last_seen_at IS NULL
            OR s.last_seen_at <= NOW() - $8::interval)
    RETURNING s.id
  ),
  ins AS (
    INSERT INTO venue_sensor_data
      (venue_place_id, ir_beam_count, thermal_headcount, noise_db, sensor_device_id, recorded_at,
       occupancy, occupancy_low, occupancy_high, dwell_minutes,
       tables_total, tables_occupied, tables_waiting, tables_to_clear)
    SELECT w.venue_place_id, $9::integer, $10::integer, $11::numeric, w.device_id,
           COALESCE($6::timestamptz, NOW()),
           $12::integer, $13::integer, $14::integer, $15::integer,
           $16::integer, $17::integer, $18::integer, $19::integer
      FROM writer w
     WHERE NOT EXISTS (SELECT 1 FROM dup)
       AND (NOT $7::boolean OR EXISTS (SELECT 1 FROM touch))
    ON CONFLICT (sensor_device_id, recorded_at) DO NOTHING
    RETURNING recorded_at
  ),
  raced AS (
    SELECT COALESCE($6::timestamptz, NOW()) AS recorded_at
      FROM writer
     WHERE NOT EXISTS (SELECT 1 FROM dup)
       AND (NOT $7::boolean OR EXISTS (SELECT 1 FROM touch))
       AND NOT EXISTS (SELECT 1 FROM ins)
  )
  SELECT d.id, d.device_id, d.venue_place_id, d.is_active,
         COALESCE((SELECT recorded_at FROM dup), (SELECT recorded_at FROM raced)) AS duplicate_of,
         (SELECT recorded_at FROM ins) AS recorded_at,
         (SELECT MAX(t.updated_at) FROM sensor_table_states t WHERE t.sensor_device_id = d.device_id) AS tables_updated_at
    FROM device d`;

const NO_FILING = null;

function ingestParams(digest, legacy, filing) {
  const gap = `${MIN_LIVE_GAP_SECONDS} seconds`;
  if (!filing) {
    return [digest, legacy, false, null, false, null, false, gap, null, null, null, null, null, null, null,
      null, null, null, null];
  }
  return [
    digest, legacy, true,
    filing.claimedDeviceId,
    filing.clientSupplied,
    filing.recordedAt,
    filing.affectsLiveFigure,
    gap,
    filing.irBeamCount,
    filing.thermalHeadcount,
    filing.noiseDb,
    filing.occupancy,
    filing.occupancyLow,
    filing.occupancyHigh,
    filing.dwellMinutes,
    filing.tablesTotal,
    filing.tablesOccupied,
    filing.tablesWaiting,
    filing.tablesToClear,
  ];
}

function setTablesAside(result) {
  const all = result.array();
  const errors = all.filter((e) => !(e.location === 'body' && e.path === 'tables'));
  return { errors, tablesRefused: errors.length !== all.length };
}

// Null, never undefined: tests pin the parameters.
const intOrNull = (v) => (v === undefined || v === null || v === '' ? null : Number(v));

/** The occupancy estimate as it will be stored. */
function occupancyEstimate(b) {
  const occupancy = intOrNull(b.occupancy);
  let low = intOrNull(b.occupancy_low);
  let high = intOrNull(b.occupancy_high);
  const unusable = occupancy === null
    || (low !== null && low > occupancy)
    || (high !== null && occupancy > high);
  if (unusable) { low = null; high = null; }
  return { occupancy, occupancyLow: low, occupancyHigh: high, dwellMinutes: intOrNull(b.dwell_minutes) };
}

// With a `filing`, stores that reading in the same statement.
async function findDeviceByApiKey(apiKey, filing = NO_FILING) {
  const digest = 'sha256:' + crypto.createHash('sha256').update(apiKey, 'utf8').digest('hex');
  // The same parameter twice, so a bad key costs what a good one does.
  const legacy = DIGEST_FORM.test(apiKey) ? digest : apiKey;
  const result = await pool.query(INGEST_SQL, ingestParams(digest, legacy, filing));
  return result.rows[0] || null;
}

// The live broadcast, run AFTER the response has been written.
function broadcastReading(req, device, body, filing, recordedAt) {
  try {
    const io = req.app.get('io');
    if (!io) return;
    io.to(`venue:${device.venue_place_id}`).emit('venue_sensor_update', {
      venue_place_id: device.venue_place_id,
      ir_beam_count: body.ir_beam_count,
      thermal_headcount: body.thermal_headcount,
      noise_db: body.noise_db,
      // What was stored: a dropped band must not reach the venue card either.
      occupancy: filing.occupancy,
      occupancy_low: filing.occupancyLow,
      occupancy_high: filing.occupancyHigh,
      dwell_minutes: filing.dwellMinutes,
      recorded_at: recordedAt,
    });
  } catch (err) {
    console.error('Sensor broadcast failed after the reading was stored:', err.message);
  }
}

function resolveRecordedAt(raw, nowMs) {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, recordedAt: null, clientSupplied: false };
  }
  // The guard against a forged time, so it checks its own input.
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'recorded_at is not a usable timestamp' };
  }
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) {
    return { ok: false, reason: 'recorded_at is not a usable timestamp' };
  }
  if (parsed > nowMs + MAX_CLOCK_SKEW_MS) {
    return { ok: false, reason: 'recorded_at is in the future; check the device clock' };
  }
  if (parsed < nowMs - MAX_BACKFILL_HOURS * 3600 * 1000) {
    return { ok: false, reason: `recorded_at is more than ${MAX_BACKFILL_HOURS}h old` };
  }
  return { ok: true, recordedAt: new Date(parsed), clientSupplied: true };
}

// From a Pi, with an x-api-key header. Scalars only: `[5]` would be a 500, and a Pi keeps retrying.
router.post('/data',
  scalarOnly(body('ir_beam_count'), 'ir_beam_count').isInt({ min: 0, max: MAX_IR_PER_READING })
    .withMessage(`ir_beam_count must be an integer 0-${MAX_IR_PER_READING}`),
  scalarOnly(body('thermal_headcount'), 'thermal_headcount').isInt({ min: 0, max: MAX_THERMAL })
    .withMessage(`thermal_headcount must be 0-${MAX_THERMAL}`),
  scalarOnly(body('noise_db'), 'noise_db').isFloat({ min: 0, max: MAX_NOISE_DB })
    .withMessage(`noise_db must be 0-${MAX_NOISE_DB}`),
  // Optional, so a device with no clock is never refused.
  scalarOnly(body('recorded_at').optional({ nullable: true, checkFalsy: true }), 'recorded_at').isISO8601()
    .withMessage('recorded_at must be an ISO 8601 timestamp'),
  body('device_id').optional({ nullable: true }).isString().isLength({ min: 1, max: 100 })
    .withMessage('device_id must be 1-100 characters'),
  scalarOnly(body('dry_run').optional({ nullable: true }), 'dry_run').isBoolean().withMessage('dry_run must be a boolean'),
  // Older firmware sends none of it; newer sends null for what it cannot say yet.
  scalarOnly(body('occupancy').optional({ nullable: true }), 'occupancy').isInt({ min: 0, max: MAX_OCCUPANCY })
    .withMessage(`occupancy must be an integer 0-${MAX_OCCUPANCY}`),
  scalarOnly(body('occupancy_low').optional({ nullable: true }), 'occupancy_low').isInt({ min: 0, max: MAX_OCCUPANCY })
    .withMessage(`occupancy_low must be an integer 0-${MAX_OCCUPANCY}`),
  scalarOnly(body('occupancy_high').optional({ nullable: true }), 'occupancy_high').isInt({ min: 0, max: MAX_OCCUPANCY })
    .withMessage(`occupancy_high must be an integer 0-${MAX_OCCUPANCY}`),
  scalarOnly(body('dwell_minutes').optional({ nullable: true }), 'dwell_minutes')
    .isInt({ min: MIN_DWELL_MINUTES, max: MAX_DWELL_MINUTES })
    .withMessage(`dwell_minutes must be an integer ${MIN_DWELL_MINUTES}-${MAX_DWELL_MINUTES}`),
  // Table monitoring: one string, shape first like every field here.
  scalarOnly(body('tables').optional({ nullable: true }), 'tables').isString()
    .isLength({ max: MAX_TABLES_LENGTH })
    .withMessage(`tables must be a string of at most ${MAX_TABLES_LENGTH} characters`),
  async (req, res) => {
    try {
      const apiKey = req.headers['x-api-key'];
      if (!apiKey || typeof apiKey !== 'string') {
        return res.status(401).json({ error: 'Missing x-api-key header' });
      }
      if (apiKey.length > MAX_API_KEY_LENGTH) {
        return res.status(401).json({ error: 'Invalid API key' });
      }

      // Reported after authentication, below.
      const { errors, tablesRefused } = setTablesAside(validationResult(req));
      const claimedDeviceId = req.body.device_id;
      // Only once the rest has passed: a refused body stores nothing.
      const tableField = errors.length === 0
        ? readTables(req.body.tables, tablesRefused)
        : { tables: null, ignored: null };
      // The same way; a bad entry is dropped, never a 400.
      const lookField = errors.length === 0
        ? sensorCameraLooks.readCameraLooks(req.body.camera_looks, Date.now())
        : { looks: null, ignored: null };

      // The key, the activation and the device_id are still checked.
      const dryRun = req.body.dry_run === true || req.body.dry_run === 'true'
        || req.body.dry_run === 1 || req.body.dry_run === '1';

      const nowMs = Date.now();
      // Only a body that passed.
      const stamp = errors.length === 0 ? resolveRecordedAt(req.body.recorded_at, nowMs) : null;

      // isBackfill: too old to tell subscribers (60 s). affectsLiveFigure: GET /:placeId/current
      // will serve it (15 minutes).
      let filing = NO_FILING;
      if (errors.length === 0 && !dryRun && stamp.ok
          // Not this device's own, so it must not write.
          && (!claimedDeviceId || typeof claimedDeviceId === 'string')) {
        const { recordedAt, clientSupplied } = stamp;
        filing = {
          claimedDeviceId: claimedDeviceId || null,
          clientSupplied,
          recordedAt,
          isBackfill: clientSupplied && recordedAt.getTime() < nowMs - BACKFILL_THRESHOLD_MS,
          affectsLiveFigure: !clientSupplied
            || recordedAt.getTime() > nowMs - CURRENT_READING_MAX_AGE_MS,
          irBeamCount: req.body.ir_beam_count,
          thermalHeadcount: req.body.thermal_headcount,
          noiseDb: req.body.noise_db,
          ...occupancyEstimate(req.body),
          tables: tableField.tables,
          ...tableCounts(tableField.tables),
        };
      }

      // Before the validation errors, so nobody without a key learns what a reading looks like.
      const device = await findDeviceByApiKey(apiKey, filing);
      if (!device) return res.status(401).json({ error: 'Invalid API key' });
      if (!device.is_active) return res.status(403).json({ error: 'Device deactivated' });

      if (errors.length > 0) return res.status(400).json({ error: errors[0].msg });

      if (req.body.device_id && req.body.device_id !== device.device_id) {
        // Or a newline would forge a log line.
        const claimed = String(req.body.device_id).replace(/[^\x20-\x7e]/g, '?').slice(0, 100);
        console.error(
          `Sensor device_id mismatch: key belongs to ${device.device_id}, payload claimed ${claimed}`
        );
        return res.status(403).json({ error: 'device_id does not match this API key' });
      }

      if (dryRun) {
        return res.status(200).json({ success: true, dry_run: true, device_id: device.device_id });
      }

      if (!stamp.ok) return res.status(400).json({ error: stamp.reason });

      // Everything refused above wrote nothing.
      if (device.duplicate_of) {
        return res.status(201).json({ success: true, recorded_at: device.duplicate_of, duplicate: true });
      }

      if (!device.recorded_at) {
        // Only the flood guard does this, and only to a live row.
        if (!filing.affectsLiveFigure) {
          throw new Error('sensor ingest wrote nothing for an unthrottled reading');
        }
        // Say HOW LONG, in the header and in the body.
        res.set('Retry-After', String(MIN_LIVE_GAP_SECONDS));
        return res.status(429).json({
          error: 'Readings are arriving too fast for this device',
          retry_after_seconds: MIN_LIVE_GAP_SECONDS,
        });
      }

      // The reading is stored and committed; answer now.
      res.status(201).json({ success: true, recorded_at: device.recorded_at });

      // Only a live reading is "what is happening now".
      if (!filing.isBackfill) broadcastReading(req, device, req.body, filing, device.recorded_at);

      // The owner's live floor. Never public: anybody can join venue:{placeId}. No tables string
      // counts as silence, and enough silence forgets the unit (sensorTables.js).
      if (filing.affectsLiveFigure) {
        if (filing.tables) applyTableReading(device, filing.tables, device.recorded_at);
        else if (!tableField.ignored) applySilentReading(device, device.recorded_at);
      }

      if (tableField.ignored) {
        try {
          noteIgnoredTables(device.device_id, tableField.ignored);
        } catch (err) {
          console.error('Sensor tables note failed after the reading was stored:', err.message);
        }
      }

      // Backfill too: a look is history wherever it lands.
      if (lookField.looks) sensorCameraLooks.storeCameraLooks(device, lookField.looks);
      if (lookField.ignored) {
        try {
          sensorCameraLooks.noteIgnoredCameraLooks(device.device_id, lookField.ignored);
        } catch (err) {
          console.error('Sensor camera looks note failed after the reading was stored:', err.message);
        }
      }
    } catch (err) {
      console.error('Sensor data ingest error:', err);
      res.status(500).json({ error: 'Failed to ingest sensor data' });
    }
  }
);

// A reading is only "current" if it is recent.

router.get('/:placeId/current',
  authenticate,
  param('placeId').isString().isLength({ min: 1, max: 255 }).withMessage('placeId required'),
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

      const { placeId } = req.params;

      const reading = await pool.query(
        `SELECT venue_place_id, ir_beam_count, thermal_headcount, noise_db,
                occupancy, occupancy_low, occupancy_high, dwell_minutes,
                sensor_device_id, recorded_at
           FROM venue_sensor_data
          WHERE venue_place_id = $1
            AND recorded_at > NOW() - INTERVAL '1 minute' * $2
          ORDER BY recorded_at DESC
          LIMIT 1`,
        [placeId, CURRENT_READING_MAX_AGE_MINUTES]
      );

      // DISTINCT, so one account cannot raise the count.
      const checkins = await pool.query(
        `SELECT COUNT(DISTINCT user_id)::int AS count
         FROM venue_checkins
         WHERE venue_place_id = $1 AND user_id IS NOT NULL AND created_at > NOW() - INTERVAL '1 hour'`,
        [placeId]
      );

      res.json({
        sensor_data: reading.rows[0] || null,
        recent_checkins: checkins.rows[0]?.count || 0,
      });
    } catch (err) {
      console.error('Get current sensor data error:', err);
      res.status(500).json({ error: 'Failed to fetch sensor data' });
    }
  }
);

// AVG skips NULLs, so an hour with no estimate is NULL and the app charts thermal.
router.get('/:placeId/history',
  authenticate,
  param('placeId').isString().isLength({ min: 1, max: 255 }).withMessage('placeId required'),
  query('hours').optional().isInt({ min: 1, max: 168 }).withMessage('hours must be 1-168'),
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

      const { placeId } = req.params;
      const hours = parseInt(req.query.hours, 10) || 24;

      const result = await pool.query(
        `SELECT
           date_trunc('hour', recorded_at) AS recorded_at,
           ROUND(AVG(thermal_headcount))::int AS thermal_headcount,
           LEAST(SUM(ir_beam_count), 2147483647)::int AS ir_beam_count,
           ROUND(AVG(noise_db)::numeric, 2) AS noise_db,
           ROUND(AVG(occupancy))::int AS occupancy,
           ROUND(AVG(occupancy_low))::int AS occupancy_low,
           ROUND(AVG(occupancy_high))::int AS occupancy_high,
           ROUND(AVG(dwell_minutes))::int AS dwell_minutes,
           COUNT(*)::int AS sample_count,
           -- [sum, non-null count] per averaged figure, so the client can fold a live reading into
           -- this hour without rounding drift (frontend/src/lib/sensorHistory.js).
           json_build_object(
             'thermal_headcount', json_build_array(SUM(thermal_headcount), COUNT(thermal_headcount)),
             'noise_db', json_build_array(SUM(noise_db), COUNT(noise_db)),
             'occupancy', json_build_array(SUM(occupancy), COUNT(occupancy)),
             'occupancy_low', json_build_array(SUM(occupancy_low), COUNT(occupancy_low)),
             'occupancy_high', json_build_array(SUM(occupancy_high), COUNT(occupancy_high)),
             'dwell_minutes', json_build_array(SUM(dwell_minutes), COUNT(dwell_minutes))
           ) AS totals
         FROM venue_sensor_data
         WHERE venue_place_id = $1
           AND recorded_at >= NOW() - INTERVAL '1 hour' * $2
         GROUP BY date_trunc('hour', recorded_at)
         ORDER BY recorded_at ASC`,
        [placeId, hours]
      );

      res.json({ readings: result.rows });
    } catch (err) {
      console.error('Get sensor history error:', err);
      res.status(500).json({ error: 'Failed to fetch sensor history' });
    }
  }
);

// GET /api/sensors/:placeId/status: is the hardware at this venue alive?
router.get('/:placeId/status',
  authenticate,
  param('placeId').isString().isLength({ min: 1, max: 255 }).withMessage('placeId required'),
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;

      const { placeId } = req.params;

      // At most one row, and the caller's own.
      const owns = await pool.query(
        'SELECT 1 FROM venue_profiles WHERE user_id = $1 AND google_place_id = $2 AND verified = true LIMIT 1',
        [req.user.id, placeId]
      );
      if (owns.rows.length === 0) {
        return res.status(403).json({ error: 'Sensor status is for the verified owner of this venue.' });
      }

      // api_key is never selected here, in either form.
      const devices = await pool.query(
        `SELECT device_id, device_name, is_active, last_seen_at, deployed_at,
                FLOOR(EXTRACT(EPOCH FROM (NOW() - last_seen_at)))::int AS seconds_since_last_seen,
                (last_seen_at IS NOT NULL
                  AND last_seen_at > NOW() - INTERVAL '1 minute' * $2) AS online
           FROM sensor_devices
          WHERE venue_place_id = $1
          ORDER BY device_id ASC`,
        [placeId, CURRENT_READING_MAX_AGE_MINUTES]
      );

      res.json({
        devices: devices.rows,
        // So the client needs no second copy.
        online_within_minutes: CURRENT_READING_MAX_AGE_MINUTES,
      });
    } catch (err) {
      console.error('Get sensor status error:', err);
      res.status(500).json({ error: 'Failed to fetch sensor status' });
    }
  }
);

// None of them returns anything about a person.

// The claim must be verified.
async function isVerifiedOwner(callerId, placeId) {
  const owns = await pool.query(
    'SELECT 1 FROM venue_profiles WHERE user_id = $1 AND google_place_id = $2 AND verified = true LIMIT 1',
    [callerId, placeId]
  );
  return owns.rows.length > 0;
}

const NOT_THE_OWNER = { error: 'Table monitoring is for the verified owner of this venue.' };

// The Tables tab is a Roost feature, so these routes ask too.
const HAS_TABLES_SQL = `SELECT 1 FROM sensor_table_states WHERE venue_place_id = $1 LIMIT 1`;

// Resolves to null when the caller may read tables, or to the 403 body.
async function tablesPlanRefusal(callerId, placeId) {
  const plan = await checkVenueTier(callerId, 'pro');
  if (plan.ok) return null;
  if (plan.unavailable) return plan.body;
  const has = await pool.query(HAS_TABLES_SQL, [placeId]);
  return { ...plan.body, has_tables: has.rows.length > 0 };
}

// Resolves to true when the handler may go on; otherwise the refusal has been written.
async function ownerMayReadTables(req, res) {
  if (rejectInvalid(req, res)) return false;
  const { placeId } = req.params;
  if (!(await isVerifiedOwner(req.user.id, placeId))) {
    res.status(403).json(NOT_THE_OWNER);
    return false;
  }
  const refusal = await tablesPlanRefusal(req.user.id, placeId);
  if (refusal) {
    res.status(403).json(refusal);
    return false;
  }
  return true;
}

// Every owner table route names its place the same way.
const placeIdParam = () => param('placeId').isString().isLength({ min: 1, max: 255 }).withMessage('placeId required');

router.get('/:placeId/tables',
  authenticate,
  placeIdParam(),
  async (req, res) => {
    try {
      if (!(await ownerMayReadTables(req, res))) return;
      res.json(await tableHistory.ownerFloor(req.params.placeId));
    } catch (err) {
      console.error('Get table floor error:', err);
      res.status(500).json({ error: 'Failed to fetch tables' });
    }
  }
);

// { hours: [{ hour, occupied, total }], timeZone }, oldest first. occupied is an average. Hours are
// instants, folded by the browser on the venue's zone. Readings with no tables are left out, not
// counted as empty.
const TABLE_HOURS_SQL = `
  SELECT hour,
         ROUND(SUM(occupied), 1) AS occupied,
         SUM(total) AS total
    FROM (
      SELECT date_trunc('hour', recorded_at) AS hour,
             sensor_device_id,
             AVG(tables_occupied)::numeric AS occupied,
             MAX(tables_total) AS total
        FROM venue_sensor_data
       WHERE venue_place_id = $1
         AND recorded_at >= NOW() - INTERVAL '7 days'
         AND tables_total > 0
       GROUP BY 1, 2
    ) per_unit
   GROUP BY hour
   ORDER BY hour`;

router.get('/:placeId/tables/hours',
  authenticate,
  placeIdParam(),
  async (req, res) => {
    try {
      if (!(await ownerMayReadTables(req, res))) return;
      const { placeId } = req.params;
      const [result, timeZone] = await Promise.all([
        pool.query(TABLE_HOURS_SQL, [placeId]),
        tableHistory.venueTimeZone(placeId),
      ]);
      res.json({
        hours: result.rows.map((r) => ({
          hour: new Date(r.hour).toISOString(),
          // numeric arrives from pg as a string, so the chart is handed numbers.
          occupied: Number(r.occupied),
          total: Number(r.total),
        })),
        timeZone,
      });
    } catch (err) {
      console.error('Get table hours error:', err);
      res.status(500).json({ error: 'Failed to fetch table hours' });
    }
  }
);

// ?day=YYYY-MM-DD, today unless asked.
router.get('/:placeId/tables/camera-looks',
  authenticate,
  placeIdParam(),
  scalarOnly(query('day').optional(), 'day').matches(/^\d{4}-\d{2}-\d{2}$/).isISO8601({ strict: true })
    .withMessage('day must be a date, YYYY-MM-DD'),
  async (req, res) => {
    try {
      if (!(await ownerMayReadTables(req, res))) return;
      const { placeId } = req.params;
      const zone = await tableHistory.venueTimeZone(placeId);
      res.json(await sensorCameraLooks.cameraLooksDay(placeId, req.query.day || null, zone));
    } catch (err) {
      console.error('Get camera looks error:', err);
      res.status(500).json({ error: 'Failed to fetch camera looks' });
    }
  }
);

// A turn is a party's time at a table, a clear the time from its leaving to the table cleared,
// waited_share the share that waited past the unit's limit. dow is 0 to 6 from Sunday. Every figure
// is null under twenty closed seatings (services/tableHistory.js).
router.get('/:placeId/tables/stats',
  authenticate,
  placeIdParam(),
  scalarOnly(query('days').optional(), 'days').isInt({ min: tableHistory.STATS_DAYS_MIN, max: tableHistory.STATS_DAYS_MAX })
    .withMessage(`days must be ${tableHistory.STATS_DAYS_MIN}-${tableHistory.STATS_DAYS_MAX}`),
  async (req, res) => {
    try {
      if (!(await ownerMayReadTables(req, res))) return;
      const days = parseInt(req.query.days, 10) || tableHistory.TURN_WINDOW_DAYS;
      res.json(await tableHistory.tableStats(req.params.placeId, days));
    } catch (err) {
      console.error('Get table stats error:', err);
      res.status(500).json({ error: 'Failed to fetch table stats' });
    }
  }
);

// { updated_at, stale, by_party: [{ party, open_now, minutes, table }] } for 2, 4, 6 and 8. With no
// known seat count a table fits up to four. open_now is null when a free table only might fit;
// minutes is null with no history.
router.get('/:placeId/tables/waits',
  authenticate,
  placeIdParam(),
  async (req, res) => {
    try {
      if (!(await ownerMayReadTables(req, res))) return;
      res.json(await tableHistory.tableWaits(req.params.placeId));
    } catch (err) {
      console.error('Get table waits error:', err);
      res.status(500).json({ error: 'Failed to fetch table waits' });
    }
  }
);

// Plans on the way, each with the table that fits best.
router.get('/:placeId/tables/incoming',
  authenticate,
  placeIdParam(),
  async (req, res) => {
    try {
      if (!(await ownerMayReadTables(req, res))) return;
      res.json(await tableHistory.tableIncoming(req.params.placeId));
    } catch (err) {
      console.error('Get table incoming error:', err);
      res.status(500).json({ error: 'Failed to fetch incoming plans' });
    }
  }
);

// Whether tables show in the app (tables_in_app, migration 131) and whether the owner is pushed.
// Both default to true. Not behind the plan gate, so a free venue can still hide its tables.
router.get('/:placeId/tables/settings',
  authenticate,
  placeIdParam(),
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;
      const settings = await tableHistory.readTableSettings(req.user.id, req.params.placeId);
      if (!settings) return res.status(403).json(NOT_THE_OWNER);
      res.json(settings);
    } catch (err) {
      console.error('Get table settings error:', err);
      res.status(500).json({ error: 'Failed to fetch table settings' });
    }
  }
);

function switchValue(v) {
  if (v === undefined || v === null) return null;
  return v === true;
}

router.put('/:placeId/tables/settings',
  authenticate,
  placeIdParam(),
  scalarOnly(body('show_in_app').optional({ nullable: true }), 'show_in_app').isBoolean({ strict: true })
    .withMessage('show_in_app must be true or false'),
  scalarOnly(body('alerts').optional({ nullable: true }), 'alerts').isBoolean({ strict: true })
    .withMessage('alerts must be true or false'),
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;
      const showInApp = switchValue(req.body.show_in_app);
      const alerts = switchValue(req.body.alerts);
      if (showInApp === null && alerts === null) {
        return res.status(400).json({ error: 'Send show_in_app or alerts, true or false.' });
      }
      const settings = await tableHistory.writeTableSettings(req.user.id, req.params.placeId, { showInApp, alerts });
      if (!settings) return res.status(403).json(NOT_THE_OWNER);
      res.json(settings);
    } catch (err) {
      console.error('Put table settings error:', err);
      res.status(500).json({ error: 'Failed to save table settings' });
    }
  }
);

// For any signed-in user, so never a table number, a table's state or a unit id. fits_now is null
// when nobody knows. No fresh floor and a venue that turned this off answer the same 404.
const NO_TABLE_DATA = { error: 'No table data for this venue.' };

const partyQuery = () => scalarOnly(query('party').optional({ nullable: true }), 'party')
  .isInt({ min: 1, max: tableHistory.PUBLIC_PARTY_MAX })
  .withMessage(`party must be 1-${tableHistory.PUBLIC_PARTY_MAX}`);

router.get('/:placeId/tables/summary',
  authenticate,
  placeIdParam(),
  partyQuery(),
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;
      const { placeId } = req.params;
      const party = parseInt(req.query.party, 10) || tableHistory.PUBLIC_PARTY_DEFAULT;
      const summaries = await tableHistory.publicSummaries([placeId], party);
      if (!Object.prototype.hasOwnProperty.call(summaries, placeId)) return res.status(404).json(NO_TABLE_DATA);
      res.json(summaries[placeId]);
    } catch (err) {
      console.error('Get table summary error:', err);
      res.status(500).json({ error: 'Failed to fetch table summary' });
    }
  }
);

router.post('/tables/summaries',
  authenticate,
  body('place_ids').isArray({ min: 1, max: tableHistory.SUMMARIES_MAX_PLACES })
    .withMessage(`place_ids must be an array of 1-${tableHistory.SUMMARIES_MAX_PLACES} place ids`),
  body('place_ids.*').isString().isLength({ min: 1, max: 255 }).withMessage('each place id must be a string'),
  scalarOnly(body('party').optional({ nullable: true }), 'party')
    .isInt({ min: 1, max: tableHistory.PUBLIC_PARTY_MAX })
    .withMessage(`party must be 1-${tableHistory.PUBLIC_PARTY_MAX}`),
  async (req, res) => {
    try {
      if (rejectInvalid(req, res)) return;
      const party = parseInt(req.body.party, 10) || tableHistory.PUBLIC_PARTY_DEFAULT;
      res.json({ summaries: await tableHistory.publicSummaries(req.body.place_ids, party) });
    } catch (err) {
      console.error('Post table summaries error:', err);
      res.status(500).json({ error: 'Failed to fetch table summaries' });
    }
  }
);

module.exports = router;
